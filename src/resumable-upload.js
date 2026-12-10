import { storageOrigin } from './upload-config.js';

export async function resumableUpload({projectURL,key,bucket,path,file,getToken,signal,onProgress=()=>{},resumeURL,UploadClass}) {
  const Upload=UploadClass || (await import('tus-js-client')).Upload;
  const origin=storageOrigin(projectURL), endpoint=origin+'/storage/v1/upload/resumable';
  const allowed=address=>{const url=new URL(address);return url.origin===origin&&!url.username&&!url.password&&(url.pathname==='/storage/v1/upload/resumable'||url.pathname.startsWith('/storage/v1/upload/resumable/'));};
  if(resumeURL&&!allowed(resumeURL))throw new Error('Endereço de retomada inválido.');
  if(signal?.aborted)throw new DOMException('Envio cancelado.','AbortError');
  return new Promise((resolve,reject)=>{
    let finished=false,upload;
    const finish=error=>{if(finished)return;finished=true;signal?.removeEventListener('abort',abort);error?reject(error):resolve(path);};
    const abort=()=>{void upload.abort().catch(()=>{});finish(new DOMException('Envio cancelado.','AbortError'));};
    upload=new Upload(file,{
      endpoint,uploadUrl:resumeURL,
      chunkSize:6*1024*1024,retryDelays:[0,1500,3000,5000,10000],uploadDataDuringCreation:true,
      storeFingerprintForResuming:false,removeFingerprintOnSuccess:true,
      headers:{apikey:key,'x-upsert':'false'},metadata:{bucketName:bucket,objectName:path,contentType:file.type,cacheControl:'300'},
      onBeforeRequest:async request=>{
        if(signal?.aborted)throw new DOMException('Envio cancelado.','AbortError');
        if(!allowed(request.getURL()))throw new Error('Destino de envio inválido.');
        const token=await getToken();
        if(!token)throw Object.assign(new Error('Sua sessão terminou. Entre novamente.'),{status:401});
        request.setHeader('Authorization','Bearer '+token);
      },
      onShouldRetry:(error,attempt,options)=>!signal?.aborted&&![401,403].includes(error?.originalResponse?.getStatus?.())&&attempt<options.retryDelays.length,
      onProgress:(sent,total)=>{if(!finished)onProgress(sent,total);},
      onSuccess:()=>finish(),
      onError:original=>{
        const error=new Error('Não foi possível enviar o arquivo. Tente salvar novamente para retomar o envio.');
        error.uploadURL=upload.url;
        const status=original?.originalResponse?.getStatus?.();if(status===401||status===403)error.status=status;
        finish(error);
      },
    });
    signal?.addEventListener('abort',abort,{once:true});
    if(signal?.aborted)abort();else upload.start();
  });
}
