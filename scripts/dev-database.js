// Dedicated local replica set; never touches the Windows MongoDB service.
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
const dbPath=fileURLToPath(new URL('../../.local-mongodb/',import.meta.url));
await mkdir(dbPath,{recursive:true});
const db=await MongoMemoryReplSet.create({replSet:{count:1,name:'rs0',storageEngine:'wiredTiger'},instanceOpts:[{port:27117,dbPath,ip:'127.0.0.1'}]});
console.log('Local development MongoDB: mongodb://127.0.0.1:27117/harvest_local?replicaSet=rs0');
for(const s of ['SIGINT','SIGTERM'])process.on(s,async()=>{await db.stop({doCleanup:false});process.exit(0)});
await new Promise(()=>{});
