// v2 minor fix 1: the poster badge must not cover long text; short text keeps the badge.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const { execFileSync } = require('child_process');
const { pathToFileURL } = require('url');
const REPO = path.join(__dirname, '..'), STUDIO = path.join(REPO, 'studio');
const { stretchScene } = require(path.join(REPO, 'src/factory/variants'));
const cases = {
  short: { title: 'Bitcoin', text: 'Ví mới có sao lưu ngoại tuyến.' },
  long7: { title: 'Vì sao Bitcoin được chú ý tuần này?', text: 'Nhóm phát triển vừa công bố phiên bản mới của ứng dụng ví điện tử, bổ sung tính năng sao lưu ngoại tuyến và bảng tóm tắt giao dịch rõ ràng hơn cho người dùng hằng ngày.' },
  long9: { title: 'Điều gì đang xảy ra với thị trường tiền điện tử?', text: 'Nhóm phát triển vừa công bố phiên bản mới của ứng dụng ví điện tử và bổ sung rất nhiều tính năng sao lưu ngoại tuyến cùng bảng tóm tắt giao dịch rõ ràng hơn cho mọi người dùng.' }
};
cases.long9.lines = [
 'Nhóm phát triển vừa công bố phiên bản mới của ứng dụng ví.',
 'Người dùng máy tính có thể sao lưu ví và xem lại giao dịch.',
 'Phiên bản điện thoại sẽ phát hành vào đầu tháng sau.'
];
function split(t) {
  const out=[]; let cur='';
  for (const w of t.split(' ')) { if (cur && (cur+' '+w).length<=64) cur+=' '+w; else { if(cur){out.push(cur);} cur=w; } }
  if(cur) out.push(cur); return out;
}
test('poster hides the gold badge over long text and keeps it for short text', { timeout: 120000 }, async () => {
 const puppeteer = await import(pathToFileURL(path.join(STUDIO,'node_modules/puppeteer-core/lib/puppeteer/puppeteer-core.js')).href);
 const browser = await puppeteer.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',args:['--no-sandbox']});
 const report={cases:{}};
 try {
  for(const [name,c] of Object.entries(cases)){
   const lines=c.lines||split(c.text); if(c.lines)c.text=c.lines.join(' ');
   if(lines.length>4) throw new Error(name+' too many lines '+lines.length+' '+c.text.length);
   const job=JSON.parse(execFileSync(process.execPath,[path.join(STUDIO,'cli.mjs'),'make','--starter','poster','--title',c.title,'--lines',lines.join('|'),'--cta','Theo dõi để xem thêm','--no-render','--json'],{encoding:'utf8'}));
   const dir=path.dirname(path.dirname(job.paths.sceneHtml));
   try{
    stretchScene(dir,10,true,!c.lines&&lines.length>1?{chat:false,title:c.title,text:c.text}:null,'poster');
    const lib=path.join(job.paths.scene,"lib");fs.mkdirSync(lib,{recursive:true});for(const sub of ["vendor","fonts","runtime"])fs.cpSync(path.join(STUDIO,"engine",sub),path.join(lib,sub),{recursive:true});
    const page=await browser.newPage(); await page.setViewport({width:1080,height:1920});
    await page.goto(pathToFileURL(job.paths.sceneHtml).href,{waitUntil:'networkidle0'});
    await page.evaluate(()=>window.__scene.ready);
    const frames=[];
    for(const t of [7.6,7.8,7.85,7.9,8,8.1,8.4,9.8]){
      await page.evaluate(t=>window.__scene.seek(t),t);
      frames.push(await page.evaluate(t=>{
        const lines=[...document.querySelectorAll('.tx')].flatMap(el=>{const range=document.createRange();range.selectNodeContents(el);return [...range.getClientRects()];});
        const st=document.getElementById('stamp'), b=st.getBoundingClientRect();
        const visible=getComputedStyle(st).opacity!=='0'&&getComputedStyle(st).display!=='none'&&getComputedStyle(st).visibility!=='hidden';
        const cx=(b.left+b.right)/2,cy=(b.top+b.bottom)/2,r=b.width/2;
        const overlaps=visible?lines.filter(l=>{const x=Math.max(l.left,Math.min(cx,l.right)),y=Math.max(l.top,Math.min(cy,l.bottom));return Math.hypot(x-cx,y-cy)<r;}).length:0;
        const content=document.getElementById('content').getBoundingClientRect();
        return {t,lines:lines.length,visible,overlaps,contentBottom:Math.round(content.bottom),textBottom:Math.round(lines[lines.length-1].bottom)};
      },t));
    }
    report.cases[name]={chars:c.text.length,frames};
    await page.close();
   }finally{fs.rmSync(dir,{recursive:true,force:true});}
  }
 }finally{await browser.close();}

 assert.equal(report.cases.short.frames.at(-1).visible, true);
 for (const name of ['long7', 'long9']) {
   assert.ok(report.cases[name].frames.at(-1).lines >= 7);
   assert.equal(report.cases[name].frames.at(-1).visible, false);
 }
 for (const [name, c] of Object.entries(report.cases)) {
   for (const f of c.frames) assert.equal(f.overlaps, 0, name + ' at ' + f.t);
 }
});
