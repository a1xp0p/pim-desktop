'use strict';
// Генерируем стандартные пакеты Office без макросов и формул из недоверенных полей.
const documentsAI=(()=>{
 const utf=s=>new TextEncoder().encode(s);
 const concat=parts=>{const out=new Uint8Array(parts.reduce((l,x)=>l+x.length,0));let i=0;for(const p of parts){out.set(p,i);i+=p.length}return out};
 const xml=s=>String(s??'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
 const le=(n,len=4)=>Uint8Array.from({length:len},(_,i)=>n>>>(8*i)&255);
 // Архив STORE. Длины и смещения считаются в байтах UTF-8.
 function zip(files){
  const blocks=[],directory=[];let offset=0;
  for(const [key,text] of Object.entries(files)){
   const name=utf(key),data=utf(text);
   let crc=-1;for(const b of data){crc^=b;for(let i=0;i<8;i++)crc=crc&1?(crc>>>1)^0xedb88320:crc>>>1}
   const meta=concat([le(20,2),le(0),le(0x210000),le(~crc),le(data.length),le(data.length),le(name.length)]);
   const file=concat([le(0x04034b50),meta,name,data]);blocks.push(file);
   directory.push(concat([le(0x02014b50),le(20,2),meta,le(0),le(0),le(0,2),le(offset),name]));
   offset+=file.length
  }
  const count=le(directory.length,2),dir=concat(directory);
  return concat([...blocks,dir,le(0x06054b50),le(0),count,count,le(dir.length),le(offset),le(0,2)])
 }
 const matrix=rows=>{const keys=[...new Set(rows.flatMap(r=>Object.keys(r)))];return [keys,...rows.map(r=>keys.map(k=>r[k]??''))]};
 function office(sheet,text,rows){
  const ns='http://schemas.openxmlformats.org/',rel=ns+'officeDocument/2006/relationships',book=sheet?'xl/workbook.xml':'word/document.xml',mime='application/vnd.openxmlformats-officedocument.';
  const link=(target,type)=>'<Relationships xmlns="'+ns+'package/2006/relationships"><Relationship Id="rId1" Type="'+rel+'/'+type+'" Target="'+target+'"/></Relationships>';
  const files={'[Content_Types].xml':'<Types xmlns="'+ns+'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/'+book+'" ContentType="'+mime+(sheet?'spreadsheetml.sheet':'wordprocessingml.document')+'.main+xml"/>'+(sheet?'<Override PartName="/xl/worksheets/sheet1.xml" ContentType="'+mime+'spreadsheetml.worksheet+xml"/>':'')+'</Types>','_rels/.rels':link(book,'officeDocument')};
  if(sheet){
   const xl=ns+'spreadsheetml/2006/main';
   files[book]='<workbook xmlns="'+xl+'" xmlns:r="'+rel+'"><sheets><sheet name="PIM" sheetId="1" r:id="rId1"/></sheets></workbook>';
   files['xl/_rels/workbook.xml.rels']=link('worksheets/sheet1.xml','worksheet');
   files['xl/worksheets/sheet1.xml']='<worksheet xmlns="'+xl+'"><sheetData>'+matrix(rows).map(row=>'<row>'+row.map(v=>typeof v==='number'?'<c><v>'+v+'</v></c>':'<c t="inlineStr"><is><t xml:space="preserve">'+xml(v)+'</t></is></c>').join('')+'</row>').join('')+'</sheetData></worksheet>'
  }else files[book]='<w:document xmlns:w="'+ns+'wordprocessingml/2006/main"><w:body>'+text.split('\n').map(l=>'<w:p><w:r><w:t xml:space="preserve">'+xml(l)+'</w:t></w:r></w:p>').join('')+'<w:sectPr/></w:body></w:document>';
  return zip(files)
 }
 // Растровые страницы A4 сохраняют кириллицу без распространения системного шрифта.
 function pdf(text){
  const canvas=document.createElement('canvas');canvas.width=1240;canvas.height=1754;
  const g=canvas.getContext('2d');g.font='24px Arial';const lines=[];
  for(const p of text.split('\n')){
   let line='';for(const ch of p){if(g.measureText(line+ch).width>1090){lines.push(line);line=''}line+=ch}lines.push(line)
  }
  if(lines.length>4600)throw Error('Разделите отчёт на части');
  const pages=Math.ceil(lines.length/46),objects=[utf('<< /Type /Catalog /Pages 2 0 R >>'),utf('<< /Type /Pages /Count '+pages+' /Kids ['+Array.from({length:pages},(_,i)=>(i*3+3)+' 0 R').join(' ')+'] >>')];
  for(let i=0;i<pages;i++){
   g.fillStyle='white';g.fillRect(0,0,1240,1754);g.fillStyle='black';lines.slice(i*46,i*46+46).forEach((l,j)=>g.fillText(l,75,95+j*34));
   const img=Uint8Array.from(atob(canvas.toDataURL('image/jpeg',.92).split(',')[1]),x=>x.charCodeAt(0)),cmd='q 595 0 0 842 0 0 cm /Img Do Q\n';
   objects.push(utf('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Img '+(i*3+4)+' 0 R >> >> /Contents '+(i*3+5)+' 0 R >>'),
    concat([utf('<< /Type /XObject /Subtype /Image /Width 1240 /Height 1754 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '+img.length+' >>\nstream\n'),img,utf('\nendstream')]),utf('<< /Length '+cmd.length+' >>\nstream\n'+cmd+'endstream'))
  }
  const parts=[utf('%PDF-1.4\n')];let pos=parts[0].length,xref='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n';
  objects.forEach((v,i)=>{xref+=String(pos).padStart(10,'0')+' 00000 n \n';const b=concat([utf(i+1+' 0 obj\n'),v,utf('\nendobj\n')]);parts.push(b);pos+=b.length});
  return concat([...parts,utf(xref+'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+pos+'\n%%EOF\n')])
 }
 function render(ext,text,rows=[]){
  if(ext==='docx'||ext==='xlsx')return office(ext==='xlsx',text,rows);
  if(ext==='pdf')return pdf(text);
  if(ext==='csv')return '\ufeff'+matrix(rows).map(r=>r.map(v=>'"'+(typeof v==='string'&&/^\s*[=+@-]/.test(v)?"'":'')+String(v).replaceAll('"','""')+'"').join(';')).join('\r\n');
  if(ext==='json')return JSON.stringify(rows,null,2);return text
 }
 return {render,matrix}
})();
