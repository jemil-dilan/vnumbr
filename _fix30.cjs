const fs=require('fs');
const p='apps/api/src/app.module.ts';
let s=fs.readFileSync(p,'utf8');
if(!s.includes("JobsModule")){
  s=s.replace("import { NotificationsModule } from './notifications/notifications.module.js';",
`import { NotificationsModule } from './notifications/notifications.module.js';
import { JobsModule } from './jobs/jobs.module.js';`);
  s=s.replace("OrdersModule, NotificationsModule, ...integrationModules],", "OrdersModule, NotificationsModule, JobsModule, ...integrationModules],");
  fs.writeFileSync(p,s);
  console.log('ok');
} else console.log('already');
