import {beforeAll,afterAll,it,expect} from 'vitest';
import {MongoMemoryReplSet} from 'mongodb-memory-server';
import mongoose from 'mongoose';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const execute=promisify(execFile);
import bcrypt from 'bcryptjs';
import {Organization,User,Document,Product,Payment} from '../src/models/index.js';
let db;
const run=async(script,env={})=>{try{const result=await execute(process.execPath,[`scripts/${script}.js`],{cwd:process.cwd(),encoding:'utf8',timeout:30000,env:{...process.env,NODE_ENV:'development',MONGODB_URI:db.getUri(),BOOTSTRAP_EMAIL:'seed@operator.test',BOOTSTRAP_PASSWORD:'Seed-Operator-Password-123',...env}});return {status:0,...result};}catch(error){return {status:error.code,stderr:error.stderr||error.message};}};
beforeAll(async()=>{db=await MongoMemoryReplSet.create({replSet:{count:1}});await mongoose.connect(db.getUri());},180000);
afterAll(async()=>{await mongoose.disconnect();await db?.stop();});
it('seeds coherent development records once and refuses production or duplicate seeds',async()=>{
 const result=await run('seed');expect(result.status,result.stderr).toBe(0);expect(await Organization.countDocuments()).toBe(1);expect(await Product.countDocuments()).toBe(6);expect(await Payment.countDocuments()).toBe(1);const invoice=await Document.findOne({kind:'invoice'});expect(invoice.paid).toBe(10000);expect(invoice.total).toBeGreaterThanOrEqual(invoice.paid);const before=await Document.countDocuments();expect((await run('seed')).status).not.toBe(0);expect(await Document.countDocuments()).toBe(before);expect((await run('seed',{NODE_ENV:'production',BOOTSTRAP_EMAIL:'forbidden@operator.test'})).status).not.toBe(0);expect(await User.exists({email:'forbidden@operator.test'})).toBeNull();
},60000);
it('bootstraps an empty production organization and resets passwords with session revocation',async()=>{
 const env={NODE_ENV:'production',ORGANIZATION_NAME:'Production bootstrap test',BOOTSTRAP_EMAIL:'production@operator.test',BOOTSTRAP_PASSWORD:'Production-Bootstrap-123'};const result=await run('bootstrap',env);expect(result.status,result.stderr).toBe(0);const user=await User.findOne({email:env.BOOTSTRAP_EMAIL}).select('+passwordHash');expect(await Document.countDocuments({organization:user.organization})).toBe(0);expect(await bcrypt.compare(env.BOOTSTRAP_PASSWORD,user.passwordHash)).toBe(true);expect((await run('bootstrap',env)).status).not.toBe(0);const reset=await run('reset-password',{RESET_EMAIL:env.BOOTSTRAP_EMAIL,RESET_PASSWORD:'Replacement-Password-123'});expect(reset.status,reset.stderr).toBe(0);const updated=await User.findById(user._id).select('+passwordHash');expect(updated.sessionVersion).toBe(user.sessionVersion+1);expect(await bcrypt.compare('Replacement-Password-123',updated.passwordHash)).toBe(true);
},60000);
