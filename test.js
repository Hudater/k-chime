const fs=require('node:fs'),assert=require('node:assert/strict')
const root=fs.mkdtempSync(require('node:os').tmpdir()+'/chime-')
const file=root+'/test.log'
const event='2026-12-17 12:48:22.192 [info] acp.tool_approval.request {"toolId":"run_command"}\n'
fs.writeFileSync(file,event)
let count=0
const monitor=require('./monitor')(file,()=>count++)
;(async()=>{
 await monitor.ready
 fs.appendFileSync(file,event.replace('request','response')+event.slice(0,39))
 await monitor.poll()
 assert.equal(count,0)
 fs.appendFileSync(file,event.slice(39))
 await monitor.poll()
 await monitor.poll()
 assert.equal(count,1)
 fs.renameSync(file,file+'.old')
 fs.writeFileSync(file,event)
 await monitor.poll()
 assert.equal(count,2)
 console.log('passed')
})().finally(()=>{monitor.dispose();fs.rmSync(root,{recursive:true})})

const palette = require('./package.json').contributes.commands
const expected = {choose:'Choose Sound',enable:'Enable for Workspace',disable:'Disable for Workspace',preview:'Preview Sound',reset:'Restore Default Sound',status:'Status'}
assert.equal(palette.length,Object.keys(expected).length)
for(const [id,label] of Object.entries(expected)){
 assert.equal(palette.find(c=>c.command==='chime.'+id)?.title,'Approval Chime: '+label)
}
