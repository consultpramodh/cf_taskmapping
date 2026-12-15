// Run: node tests/task-name-doubled-so.test.js
const vm=require('vm'),fs=require('fs');const ctx={console};vm.createContext(ctx);
for(const f of fs.readdirSync(require('path').join(__dirname,'..','apps-script')).filter(f=>f.endsWith('.gs')).sort())vm.runInContext(fs.readFileSync(require('path').join(__dirname,'..','apps-script',f),'utf8'),ctx);
vm.runInContext(`tmv3_verifiedTitleContext_=function(r){return {verified:true,customerName:'Fran Conway',address:'1 Main St',phone:'(416) 555-1212',orderNumber:r.order};}`,ctx);
const name=(v,src,order,fp)=>vm.runInContext('tmv3_desiredTaskName_',ctx)({vertical:v,order,serviceFireplaceNumber:fp||0},{sourceTaskTitle:src}).value;
let fail=0;const eq=(a,b,m)=>{console.log((a===b?'PASS ':'FAIL ')+m+' => '+a);if(a!==b)fail++;};
eq(name('Service','Level 2 - SO#586157 - Fran Conway - FP#2','586157',2),'Level 2 - SO#586157 - Fran Conway - FP#2','Service correct name kept');
eq(name('Service','Level 2 - SO#586157 - SO#586157 - Fran Conway - FP#2','586157',2),'Level 2 - SO#586157 - Fran Conway - FP#2','Service doubled name repaired');
eq(name('Delivery','SO#586438 - SO#586438: Sky contracting CROWN VERITY  - Sky Contracting Inc - - (905) 820-5500','586438'),'SO#586438: Sky contracting CROWN VERITY  - Sky Contracting Inc - - (905) 820-5500','Delivery doubled name repaired');
eq(name('Service','Level 1 - Fran Conway','586157'),'Level 1 - SO#586157 - Fran Conway','No SO# -> prefixed once');
eq(name('Install','SO#587196 - Igne Ferro Inc -','587196'),'SO#587196 - Fran Conway - (416) 555-1212','Install rename rule still works');
const once=name('Service','Level 2 - SO#586157 - Fran Conway','586157');eq(name('Service',once,'586157'),once,'Stable: applying twice changes nothing');
process.exit(fail?1:0);
