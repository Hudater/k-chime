const fs = require('node:fs/promises')
const path = require('node:path')
const play = require('node:util').promisify(require('node:child_process').execFile)
exports.activate = context => {
  const {commands,window,workspace,env} = require('vscode')
  const dir = path.join(require('node:os').homedir(),'.kiro','approval-chime')
  const sound = path.join(dir,'sound.wav')
  const bundled = path.join(__dirname,'chime.wav')
  async function prepare(){
    await fs.mkdir(dir,{recursive:true})
    try { await fs.copyFile(bundled,sound,fs.constants.COPYFILE_EXCL) }
    catch(e){ if(e.code!=='EEXIST') throw e }
  }
  let listener
  async function start(){
    if(process.platform!=='darwin'||env.remoteName||!workspace.isTrusted||listener) return
    await prepare()
    const file=path.join(path.dirname(context.logUri.fsPath),'kiro.kiroAgent','Kiro Logs.log')
    listener ??= require('./monitor')(file,()=>{
      play('/usr/bin/afplay',[sound]).catch(e=>window.showErrorMessage('Approval Chime — '+e.message))
    })
    await listener.ready
  }
  context.subscriptions.push({dispose(){listener?.dispose()}})
  if(context.workspaceState.get('enabled',true)) start().catch(e=>window.showErrorMessage(e.message))
  async function run(id){
    if(process.platform!=='darwin'||env.remoteName||!workspace.isTrusted)
      throw Error('Open a trusted local project on macOS.')
    if(id==='status') return window.showInformationMessage(listener?.status() || 'Disabled')
    if(id==='enable'||id==='disable'){
      await context.workspaceState.update('enabled',id==='enable')
      if(id==='enable') await start()
      else { listener?.dispose(); listener=undefined }
      return window.showInformationMessage('Approval Chime '+id+'d for this workspace.')
    }
    await prepare()
    if(id==='choose'||id==='reset'){
      let input=bundled
      if(id==='choose'){
        const pick=await window.showOpenDialog({canSelectMany:false,filters:{Audio:['wav','mp3','aiff','m4a','caf']}})
        if(!pick) return
        input=pick[0].fsPath
      }
      const tmp=await fs.mkdtemp(path.join(dir,'convert-'))
      try {
        const output=path.join(tmp,'sound.wav')
        await play('/usr/bin/afconvert',['-f','WAVE','-d','LEI16',input,output])
        await fs.rename(output,sound)
      } finally { await fs.rm(tmp,{recursive:true,force:true}) }
    }
    await play('/usr/bin/afplay',[sound])
  }
  for(const id of ['status','enable','disable','choose','preview','reset'])
    context.subscriptions.push(commands.registerCommand('chime.'+id,()=>run(id).catch(e=>{
      window.showErrorMessage('Approval Chime — '+e.message)
    })))
}
