const fs = require('node:fs/promises')
const {StringDecoder} = require('node:string_decoder')
module.exports = function monitor(file, notify) {
  let inode, offset=0, pending='', busy=false, stopped=false, decoder=new StringDecoder()
  let status='Starting', count=0, initial=true
  async function poll(){
    if(busy || stopped) return
    busy=true
    let handle
    try {
      handle=await fs.open(file,'r')
      const {ino,size}=await handle.stat()
      if(ino!==inode || size<offset){
        inode=ino
        offset=initial?size:0
        pending=''
        decoder=new StringDecoder()
      }
      initial=false
      status='Listening'
      while(offset<size && !stopped){
        const buffer=Buffer.alloc(Math.min(65536,size-offset))
        const {bytesRead}=await handle.read(buffer,0,buffer.length,offset)
        if(!bytesRead) break
        offset+=bytesRead
        const lines=(pending+decoder.write(buffer.subarray(0,bytesRead))).split('\n')
        pending=lines.pop().slice(-8192)
        for(const line of lines){
          if(!stopped && /^\d{4}-\d\d-\d\d [\d:.]+ \[info\] acp\.tool_approval\.request \{/.test(line)){
            count++
            notify()
          }
        }
      }
    } catch(e){
      if(e.code==='ENOENT') initial=false
      status='Waiting for Kiro Logs.log ('+e.code+')'
    } finally {
      if(handle) await handle.close().catch(()=>{})
      busy=false
    }
  }
  const timer=setInterval(poll,400)
  const ready=poll()
  return {ready,poll,status:()=>status+' · '+count+' requests detected · '+file,
    dispose(){stopped=true;clearInterval(timer)}}
}
