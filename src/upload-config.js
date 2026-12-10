export function storageOrigin(projectURL) {
  const url=new URL(projectURL);
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname!=='/')throw new Error('Endereço de armazenamento inválido.');
  if(/^[a-z0-9-]+\.supabase\.co$/.test(url.hostname))url.hostname=url.hostname.replace('.supabase.co','.storage.supabase.co');
  return url.origin;
}
