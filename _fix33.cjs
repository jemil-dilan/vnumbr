const fs=require('fs');
const p='apps/web/src/app/admin/jobs/page.tsx';
let s=fs.readFileSync(p,'utf8');
s=s.replace(`active="readiness"`, `active="jobs"`);
fs.writeFileSync(p,s); console.log('ok');
