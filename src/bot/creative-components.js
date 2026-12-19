'use strict';
const cache=new Map();
function encode(bot,components){
  const version=bot.version||bot.registry?.version?.minecraftVersion;
  const data=require('minecraft-data')(version);
  if(!JSON.stringify(data.protocol.types.UntrustedSlotComponent||'').includes('ByteArray'))return components;
  let serializer=cache.get(version);
  if(!serializer){serializer=require('minecraft-protocol').createSerializer({state:'play',isServer:false,version});cache.set(version,serializer);}
  return components.map(c=>{
    if(Buffer.isBuffer(c.data)||c.data instanceof Uint8Array)return{type:c.type,data:Buffer.from(c.data)};
    // Creative client->server slots use length-prefixed component payloads in
    // newer protocols; regular inventory slots use decoded component objects.
    const packet=serializer.proto.createPacketBuffer('SlotComponent',c);
    let offset=0;while(packet[offset++]&128){if(offset>5)throw Error('Invalid component type encoding');}
    return{type:c.type,data:packet.subarray(offset)};
  });
}
function equal(bot,a,b){return require('node:util').isDeepStrictEqual(encode(bot,a||[]),encode(bot,b||[]));}
module.exports={encode,equal};
