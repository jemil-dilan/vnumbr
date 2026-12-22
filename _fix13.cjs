const fs=require('fs');
const p='apps/web/src/app/checkout/page.tsx';
let s=fs.readFileSync(p,'utf8');
const old = `<Link className="ui-button ui-button-secondary" href="/account">Voir mon compte</Link>`;
if(!s.includes(old)) { console.log('no'); process.exit(0); }
s=s.replace(old, `<Link className="ui-button ui-button-secondary" href={\`/checkout/\${encodeURIComponent(created.id)}\`}>Voir la commande</Link>\n                    <Link className="ui-button ui-button-secondary" href="/account">Mon compte</Link>`);
fs.writeFileSync(p,s); console.log('ok');
