import { MAX_IMAGE_SIZE, validateImage, validateImageInput } from './project.js';
import { validatePDF, hasPDFSignature } from './documents.js';

const MAX_EDGE = 3200, MAX_RENDER_PIXELS = 10_000_000, MAX_IMPORT_BYTES = 80*1024*1024;
function cancelled(signal) { if(signal?.aborted) throw new DOMException('Preparação cancelada.','AbortError'); }
function encode(canvas, quality) { return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('Não foi possível preparar a imagem.')),'image/webp',quality)); }
async function webImage(canvas,name,signal) {
  let blob;
  for(const quality of [0.95,0.85,0.72]) { cancelled(signal);blob=await encode(canvas,quality);if(blob.size<=MAX_IMAGE_SIZE)break; }
  if(blob.size>MAX_IMAGE_SIZE)throw new Error('A imagem continua muito grande. Exporte uma versão com dimensões menores.');
  const ext=blob.type==='image/webp'?'webp':blob.type==='image/png'?'png':'jpg';
  const file=new File([blob],name.replace(/\.[^.]+$/,'')+'.'+ext,{type:blob.type});validateImage(file);return file;
}

export async function prepareImage(file,{signal}={}) {
  validateImageInput(file);cancelled(signal);
  let bitmap;
  try { bitmap=await createImageBitmap(file); }
  catch { cancelled(signal);throw new Error(`${file.name}: esse arquivo não é uma imagem válida.`); }
  try {
    cancelled(signal);
    if(!bitmap.width||!bitmap.height||bitmap.width*bitmap.height>100_000_000)throw new Error('A imagem tem dimensões muito grandes. Exporte uma versão menor.');
    if(file.size<=MAX_IMAGE_SIZE)return file;
    const scale=Math.min(1,MAX_EDGE/Math.max(bitmap.width,bitmap.height));
    const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
    try { canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);return await webImage(canvas,file.name,signal); }
    finally { canvas.width=canvas.height=0; }
  } finally { bitmap.close(); }
}

export async function preparePDF(file,{pages=false,available=40,base='/',signal,onProgress=()=>{}}={}) {
  validatePDF(file);cancelled(signal);
  if(!hasPDFSignature(new Uint8Array(await file.slice(0,8).arrayBuffer()),new Uint8Array(await file.slice(-4096).arrayBuffer())))throw new Error('Esse arquivo não é um PDF válido.');
  const pdfjs=await import('pdfjs-dist/legacy/build/pdf.mjs');
  const {default:workerURL}=await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc=workerURL;
  const data=new Uint8Array(await file.arrayBuffer());cancelled(signal);
  const task=pdfjs.getDocument({data,
    isEvalSupported:false,enableXfa:false,disableFontFace:true,maxImageSize:64_000_000,
    cMapUrl:base+'pdfjs/cmaps/',cMapPacked:true,standardFontDataUrl:base+'pdfjs/standard_fonts/',
    wasmUrl:base+'pdfjs/wasm/',useWorkerFetch:true});
  const abort=()=>{void task.destroy();};signal?.addEventListener('abort',abort,{once:true});
  try {
    cancelled(signal);const pdf=await task.promise;cancelled(signal);
    if(pdf.numPages>500)throw new Error('Use um PDF com até 500 páginas para anexar.');
    if(pages&&pdf.numPages>available)throw new Error(`O PDF tem ${pdf.numPages} páginas. Cabem mais ${available} imagens neste trabalho; anexe o arquivo ou divida o PDF para importar as páginas.`);
    const images=[];let bytes=0;
    if(pages)for(let index=1;index<=pdf.numPages;index++) {
      cancelled(signal);onProgress(index,pdf.numPages);
      const page=await pdf.getPage(index),original=page.getViewport({scale:1});
      const scale=Math.min(MAX_EDGE/Math.max(original.width,original.height),Math.sqrt(MAX_RENDER_PIXELS/(original.width*original.height)));
      if(!Number.isFinite(scale)||scale<=0)throw new Error('O PDF contém uma página com tamanho inválido.');
      const viewport=page.getViewport({scale}),canvas=document.createElement('canvas');
      canvas.width=Math.max(1,Math.ceil(viewport.width));canvas.height=Math.max(1,Math.ceil(viewport.height));
      try {
        await page.render({canvasContext:canvas.getContext('2d'),viewport,background:'#ffffff',annotationMode:pdfjs.AnnotationMode.DISABLE}).promise;
        const image=await webImage(canvas,`${file.name.replace(/\.pdf$/i,'')}-pagina-${index}.webp`,signal);
        bytes+=image.size;if(bytes>MAX_IMPORT_BYTES)throw new Error('As páginas convertidas ficaram muito grandes. Divida o PDF em arquivos menores.');
        images.push({file:image,alt:`Página ${index} de ${file.name}`.slice(0,600)});
      }finally{canvas.width=canvas.height=0;page.cleanup();await pdf.cleanup();}
    }
    return {images,pages:pdf.numPages,file:new File([file],file.name,{type:'application/pdf',lastModified:file.lastModified})};
  }catch(error){
    if(signal?.aborted)throw new DOMException('Preparação cancelada.','AbortError');
    if(error?.name==='PasswordException')throw new Error('O PDF está protegido por senha. Exporte uma cópia sem senha para enviar.');
    throw error;
  }finally{signal?.removeEventListener('abort',abort);await task.destroy();}
}
