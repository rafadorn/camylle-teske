export const DOCUMENT_BUCKET = 'portfolio-documents';
export const MAX_PDF_SIZE = 40 * 1024 * 1024;
export const MAX_DOCUMENTS = 5;
export const publicDocumentPath = /^published\/documents\/[a-f0-9]{64}\.pdf$/;

export const projectDocuments = project => project.documents === undefined ? [] : project.documents;

export function validateDocuments(documents) {
  if (!Array.isArray(documents) || documents.length > MAX_DOCUMENTS) throw new Error('Use até 5 PDFs por trabalho.');
  const paths = new Set();
  for (const document of documents) {
    if (!document || typeof document.path !== 'string' || document.path.length > 512
      || !/^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+\.pdf$/.test(document.path) || document.path.includes('..')
      || paths.has(document.path)) throw new Error('Caminho de PDF inválido.');
    paths.add(document.path);
    if (typeof document.name !== 'string' || !document.name.trim() || document.name.length > 200) throw new Error('Dê um nome ao PDF com até 200 caracteres.');
    if (!Number.isSafeInteger(document.size) || document.size < 8 || document.size > MAX_PDF_SIZE) throw new Error('Cada PDF pode ter até 40 MB.');
  }
  return documents;
}

export function documentsForSave(project) {
  return validateDocuments(projectDocuments(project)).map(({path,name,size})=>({path,name:name.trim(),size}));
}

export function validatePDF(file) {
  if (!file || !/\.pdf$/i.test(file.name || '') || !['','application/pdf','application/x-pdf'].includes(file.type || '')) throw new Error('Escolha um arquivo PDF.');
  if (file.size < 8 || file.size > MAX_PDF_SIZE) throw new Error('Cada PDF pode ter até 40 MB.');
}

export function hasPDFSignature(header, tail = header) {
  return new TextDecoder('ascii').decode(header.subarray(0,5)) === '%PDF-'
    && new TextDecoder('ascii').decode(tail.subarray(Math.max(0,tail.length-4096))).includes('%%EOF');
}

export function downloadName(name) {
  return (String(name).replace(/\.pdf$/i,'').replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g,'_').slice(0,180) || 'Documento') + '.pdf';
}

export function fileSize(bytes) { return bytes < 1024*1024 ? `${Math.max(1,Math.ceil(bytes/1024))} KB` : `${(bytes/(1024*1024)).toFixed(1).replace('.',',')} MB`; }
