// Public issue-form triage. All form values are untrusted. No access to sales systems.
import {readFileSync, appendFileSync, statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const choices = [
 ['Compare builds before shipping','Catch retry or ordering errors','Check cancellation and expiry','Export review evidence','Other synthetic contract'],
 ['Each pull request','Each release','Periodic review','One-time evaluation'],
 ['Developer feedback','Team evaluation','Interested in a future paid team edition']
];
const keys = ['Which recurring check is missing?', 'Expected frequency', 'What should pass and what should fail?', 'Intended use'];
export function triage(e) {
 const i=e?.issue;
 const skip={classification:'UNCLASSIFIED'};
 if (e?.repository?.id!==1501175700 || e.repository.full_name!=='sayod111/contract-guard' || e.repository.private!==false ||
     !['opened','edited','reopened','closed'].includes(e.action) || !Number.isSafeInteger(i?.number) || i.number<1 ||
     i.pull_request || i.user?.type!=='User' || !Number.isSafeInteger(i.user.id) || i.user.id<=0 ||
     i.user.id===e.repository.owner?.id || i.author_association==='OWNER') return skip;
 const id='1501175700/'+i.number;
 if (i.state==='closed') return {id,classification:'CLOSED'};
 if (i.state!=='open' || typeof i.body!=='string' || i.body.length>6000 || typeof i.title!=='string' || !i.title.startsWith('[Workflow]')) return skip;
 const text=i.body.replace(/\r\n/g,'\n').trim();
 const sections=text.split(/^### /m);
 if (sections.length!==5 || sections[0]!=='' || keys.some((k,j)=>!sections[j+1].startsWith(k+'\n'))) return skip;
 const a=keys.map((k,j)=>sections[j+1].slice(k.length).trim());
 const [check,frequency,use]=[a[0],a[1],a[3]].map((item,j)=>choices[j].indexOf(item));
 if (Math.min(check,frequency,use)<0 || a[2].length<20 || /https?:|@|_No response_|secret|password|token/i.test(a[2])) return skip;
 const classification=use===2 && frequency!==3 && check!==4 ? 'RECURRING_INTEREST_REVIEW' :
   use===0 ? 'DEVELOPER_FEEDBACK' : 'EVALUATION_REVIEW';
 return {id,revision:createHash('sha256').update(id+'\n'+text).digest('hex'),classification,check,frequency};
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
 const path=process.env.GITHUB_EVENT_PATH;
 const result=statSync(path).size<=262144 ? triage(JSON.parse(readFileSync(path,'utf8'))) : {classification:'OVERSIZE'};
 const summary='### Workflow request · '+result.classification+'\n\n'+
  JSON.stringify(result)+'\n\nAdvisory only. Check the latest open revision before review. No buyer qualification, sale or response authorization.\n';
 appendFileSync(process.env.GITHUB_STEP_SUMMARY,summary);
 console.log(JSON.stringify(result));
}
