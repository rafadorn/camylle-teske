// A real, self-contained PDF: different vector artwork and text on each page.
export function pdfFixture({pages=2,padding=0}={}) {
  const font=3+pages*2,objects=[null,'<< /Type /Catalog /Pages 2 0 R >>',`<< /Type /Pages /Kids [${Array.from({length:pages},(_,i)=>`${3+i*2} 0 R`).join(' ')}] /Count ${pages} >>`];
  for(let i=0;i<pages;i++) {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${4+i*2} 0 R >>`);
    const content=`${i%2?'0.8 0.2 0.4':'0.1 0.3 0.8'} rg 0 0 300 200 re f 1 1 1 rg BT /F1 24 Tf 30 100 Td (Pagina ${i+1}) Tj ET`;
    objects.push(`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`);
  }
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  if(padding)objects.push(`<< /Length ${padding} >>\nstream\n${' '.repeat(padding)}\nendstream`);
  let value='%PDF-1.7\n',offsets=[0];
  for(let i=1;i<objects.length;i++) {offsets.push(Buffer.byteLength(value));value+=`${i} 0 obj\n${objects[i]}\nendobj\n`;}
  const xref=Buffer.byteLength(value);
  value+=`xref\n0 ${objects.length}\n0000000000 65535 f \n${offsets.slice(1).map(offset=>String(offset).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(value);
}
