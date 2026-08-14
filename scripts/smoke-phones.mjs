/**
 * Tests the phone backfill for accounts created before signup collected one.
 *
 *   node --env-file=.env.local scripts/smoke-phones.mjs
 *
 * Creates a legacy-shaped user (no phone at all), runs the migration against it,
 * and checks the number is derived rather than random, is flagged as a
 * placeholder, and is replaced — permanently — once the user supplies their own.
 */
import mongoose from "mongoose";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
const BASE="http://localhost:3000";
const IP=`198.51.100.${Math.floor(Math.random()*200)+1}`;
await mongoose.connect(process.env.MONGODB_URI);
const db=mongoose.connection.db;
let p=0,f=0;
const ck=(n,c,d)=>{c?(p++,console.log("  ok   "+n)):(f++,console.log("  FAIL "+n+" — "+JSON.stringify(d)))};
async function call(path,{method="POST",body,token}={}){
  const r=await fetch(BASE+path,{method,headers:{"Content-Type":"application/json","x-forwarded-for":IP,...(token?{Authorization:"Bearer "+token}:{})},body:body?JSON.stringify(body):undefined});
  let j=null; try{j=await r.json()}catch{} return {status:r.status,body:j};
}
// A user created the OLD way — no phone at all, exactly like the legacy rows.
const email=`legacy.${Date.now()}@example.com`;
const uid=new mongoose.Types.ObjectId();
await db.collection("users").insertOne({_id:uid,fullName:"Legacy User",email,passwordHash:await bcrypt.hash("supersecret123",12),isVerified:true,createdAt:new Date(),updatedAt:new Date()});

console.log("\nbackfill on a legacy account");
{
  const before=await db.collection("users").findOne({_id:uid});
  ck("starts with no phone", before.phone===undefined, before.phone);
  const {execSync}=await import("node:child_process");
  execSync("node --env-file=.env.local scripts/backfill-phones.mjs",{cwd:process.cwd()});
  const after=await db.collection("users").findOne({_id:uid});
  ck("backfill assigned a phone", /^0(70|71|80|81|90|91)\d{8}$/.test(after.phone||""), after.phone);
  ck("flagged as placeholder", after.phonePlaceholder===true, after.phonePlaceholder);

  // Determinism: the derived number must match what the script computes.
  const dg=crypto.createHash("sha256").update(uid.toString()).digest();
  const pre=["70","71","80","81","90","91"][dg.readUInt32BE(0)%6];
  const expected=`0${pre}${String(dg.readUInt32BE(4)%100000000).padStart(8,"0")}`;
  ck("number is derived from the _id, not random", after.phone===expected, [after.phone,expected]);
}

console.log("\nrepairs a number the API would reject");
{
  const {execSync}=await import("node:child_process");
  // However it got there, a stored number that fails validation leaves the user
  // unable to use the airtime pre-fill — so the migration replaces it too.
  await db.collection("users").updateOne({_id:uid},{$set:{phone:"080833747870"}});
  execSync("node --env-file=.env.local scripts/backfill-phones.mjs",{cwd:process.cwd()});
  const after=await db.collection("users").findOne({_id:uid});
  ck("invalid 12-digit number was replaced", /^0(70|71|80|81|90|91)\d{8}$/.test(after.phone||""), after.phone);

  await db.collection("users").updateOne({_id:uid},{$set:{phone:"12345678901"}});
  execSync("node --env-file=.env.local scripts/backfill-phones.mjs",{cwd:process.cwd()});
  const after2=await db.collection("users").findOne({_id:uid});
  ck("invalid prefix was replaced", /^0(70|71|80|81|90|91)\d{8}$/.test(after2.phone||""), after2.phone);
  ck("repair is deterministic, same as the backfill", after2.phone===after.phone, [after.phone,after2.phone]);
}

console.log("\nthe legacy user can now sign in and see it");
const known="424242";
await call("/api/auth/login",{body:{email,password:"supersecret123"}});
await db.collection("verificationcodes").updateOne({email,purpose:"login",consumedAt:null},{$set:{codeHash:await bcrypt.hash(known,12),attempts:0}},{sort:{createdAt:-1}});
const v=await call("/api/auth/verify-code",{body:{email,code:known,purpose:"login"}});
const token=v.body?.token;
{
  ck("logs in", Boolean(token), v.status);
  ck("verify-code returns the phone", /^0\d{10}$/.test(v.body?.user?.phone||""), v.body?.user);
  ck("verify-code flags it as a placeholder", v.body?.user?.phonePlaceholder===true, v.body?.user);
  const me=await call("/api/auth/me",{method:"GET",token});
  ck("/auth/me flags it too", me.body?.user?.phonePlaceholder===true, me.body?.user);
}

console.log("\nPATCH /api/users/phone");
{
  const bad=await call("/api/users/phone",{method:"PATCH",token,body:{phone:"12345678901"}});
  ck("rejects an invalid number", bad.status===400, bad.body?.error);

  const ok=await call("/api/users/phone",{method:"PATCH",token,body:{phone:"08055512345"}});
  ck("sets the real number", ok.body?.user?.phone==="08055512345", ok.body?.user);
  ck("CLEARS the placeholder flag", ok.body?.user?.phonePlaceholder===false, ok.body?.user);

  const me=await call("/api/auth/me",{method:"GET",token});
  ck("the change persists", me.body?.user?.phone==="08055512345" && me.body.user.phonePlaceholder===false, me.body?.user);

  const anon=await call("/api/users/phone",{method:"PATCH",body:{phone:"08055512345"}});
  ck("requires auth", anon.status===401, anon.status);
}

console.log("\na re-run must not touch a corrected number");
{
  const {execSync}=await import("node:child_process");
  execSync("node --env-file=.env.local scripts/backfill-phones.mjs",{cwd:process.cwd()});
  const after=await db.collection("users").findOne({_id:uid});
  ck("user-supplied number survives a re-run", after.phone==="08055512345", after.phone);
  ck("flag stays cleared", after.phonePlaceholder===false, after.phonePlaceholder);
}

// New signups are unaffected.
console.log("\nnew signups still set their own");
{
  const e2=`fresh.${Date.now()}@example.com`;
  await call("/api/auth/signup",{body:{fullName:"Fresh User",email:e2,phone:"08123456789",password:"supersecret123"}});
  await db.collection("verificationcodes").updateOne({email:e2,purpose:"login",consumedAt:null},{$set:{codeHash:await bcrypt.hash(known,12),attempts:0}},{sort:{createdAt:-1}});
  const r=await call("/api/auth/verify-code",{body:{email:e2,code:known,purpose:"login"}});
  ck("signup phone is not a placeholder", r.body?.user?.phonePlaceholder===false, r.body?.user);
  await db.collection("users").deleteOne({email:e2});
}

await db.collection("users").deleteOne({_id:uid});
console.log(`\n${p} passed, ${f} failed`);
await mongoose.disconnect();
process.exit(f>0?1:0);
