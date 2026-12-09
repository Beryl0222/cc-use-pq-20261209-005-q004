import { need } from "./wire.js";
import { order } from "./fields.js";
import type { Clarification, Located, NameArrival, Provenance, Start } from "./declaration.js";
import { interpretArrival, type Candidate } from "./codes.js";
import type { Scope } from "./scope.js";

export type NameStatus="resolved"|"ambiguous"|"clarified";

export interface ClarifyRecord {
  source:string;
  code:string;
  reason:string;
  when:string;
  proof:Provenance;
}

export interface NameEntry {
  id:string;
  locale:string;
  /** 完整收到的多字节译名（分块重组后才会进入此状态）。 */
  name:string;
  /** 来件原句，现场查询时原样可查。 */
  sentence:string;
  source:string|null;
  code:string|null;
  /** 所属批次的确认日期，译名生效的时间界。 */
  when:string;
  batch:string;
  proof:Provenance;
  status:NameStatus;
  candidates:Candidate[];
  resolution:{source:string|null;code:string;origin:string}|null;
  clarify:ClarifyRecord|null;
}

function cloneProof(proof:Provenance):Provenance {
  return {range:{...proof.range},body:{...proof.body},hash:proof.hash};
}

function cloneEntry(entry:NameEntry):NameEntry {
  return {
    ...entry,
    candidates:entry.candidates.map(candidate=>({...candidate,names:{...candidate.names}})),
    resolution:entry.resolution?{...entry.resolution}:null,
    proof:cloneProof(entry.proof),
    clarify:entry.clarify?{...entry.clarify,proof:cloneProof(entry.clarify.proof)}:null,
  };
}

function newer(a:NameEntry,b:NameEntry):boolean {
  return order(a.when,b.when)!==-1 &&
    (a.when!==b.when || a.proof.range.from>=b.proof.range.from);
}

/**
 * 译名来件台账。每次收件重建 Ledger 时新建；一个密封批次的事件先写入
 * clone 出的草稿，全部通过后才替换正式台账，保证坏批次不会让候选提前生效。
 */
export class NameBook {
  private readonly entries=new Map<string,NameEntry>();

  clone():NameBook {
    const book=new NameBook();
    for(const entry of this.entries.values()) book.entries.set(entry.id,cloneEntry(entry));
    return book;
  }

  all():NameEntry[] {
    return [...this.entries.values()].sort((a,b)=>
      order(a.when,b.when)||a.proof.range.from-b.proof.range.from||order(a.id,b.id));
  }

  get(id:string):NameEntry|undefined {
    return this.entries.get(id);
  }

  addArrival(row:Located<NameArrival>,start:Start,scope:Scope):NameEntry {
    const arrival=row.value;
    const at=row.proof.range.from;
    need(!this.entries.has(arrival.id),"name_used",at,"译名来件编号在已接收批次中重复");
    const interpretation=interpretArrival(scope,arrival,at);
    const entry:NameEntry={
      id:arrival.id,
      locale:arrival.locale,
      name:arrival.name,
      sentence:arrival.sentence,
      source:arrival.source,
      code:arrival.code,
      when:start.at,
      batch:start.batch,
      proof:row.proof,
      status:interpretation.status,
      candidates:interpretation.candidates,
      resolution:interpretation.resolution,
      clarify:null,
    };
    this.entries.set(entry.id,entry);
    return entry;
  }

  addClarification(row:Located<Clarification>,start:Start):void {
    const decision=row.value;
    const at=row.proof.range.from;
    const target=this.entries.get(decision.arrival);
    need(target,"clarify_missing",at,"澄清记录指向的译名来件不存在");
    need(target.status==="ambiguous","clarify_state",at,"只有存在两种解释的来件才能澄清来源");
    const choice=target.candidates.find(candidate=>
      candidate.source===decision.source&&candidate.code===decision.code);
    need(choice,"clarify_candidate",at,"澄清选择不在现场列出的候选之中");
    target.status="clarified";
    target.resolution={source:choice.source,code:choice.code,origin:choice.origin};
    target.clarify={source:decision.source,code:decision.code,reason:decision.reason,when:start.at,proof:row.proof};
  }

  /** 某机构某简码在指定日期可用于签发的完整译名；多份来件取最新。 */
  effective(source:string,code:string,locale:string,date:string):{name:string;entry:NameEntry}|null {
    let best:NameEntry|null=null;
    for(const entry of this.entries.values()){
      if(entry.locale!==locale) continue;
      const resolution=entry.resolution;
      if(!resolution||resolution.source!==source||resolution.code!==code) continue;
      if(entry.when>date) continue;
      if(entry.status==="clarified"&&entry.clarify&&entry.clarify.when>date) continue;
      if(!best||newer(entry,best)) best=entry;
    }
    return best?{name:best.name,entry:best}:null;
  }

  /** 尚未澄清、候选包含该机构简码且在请求日期前已收到的来件：此时英文签必须挂起。 */
  blocking(source:string,code:string,locale:string,date:string):NameEntry|null {
    for(const entry of this.entries.values()){
      if(entry.status!=="ambiguous"||entry.locale!==locale) continue;
      if(entry.when>date) continue;
      if(entry.candidates.some(candidate=>candidate.source===source&&candidate.code===code)) return entry;
    }
    return null;
  }

  /** 与某件实物的机构简码相关的全部来件（含未澄清候选），供逐项回查。 */
  forItem(source:string,code:string):NameEntry[] {
    return this.all().filter(entry=>
      (entry.resolution?.source===source&&entry.resolution?.code===code)||
      entry.candidates.some(candidate=>candidate.source===source&&candidate.code===code));
  }

  counts():{resolved:number;ambiguous:number;clarified:number} {
    const counts={resolved:0,ambiguous:0,clarified:0};
    for(const entry of this.entries.values()) counts[entry.status]++;
    return counts;
  }
}

export interface NameFilter {
  status?:string;
  source?:string;
  code?:string;
}

export function nameReport(book:NameBook,filter:NameFilter){
  const status=filter.status??"all";
  need(status==="all"||status==="resolved"||status==="ambiguous"||status==="clarified",
    "option",0,"译名状态筛选不合法");
  let items=book.all();
  if(status!=="all") items=items.filter(entry=>entry.status===status);
  if(filter.source){
    items=items.filter(entry=>
      entry.source===filter.source||
      entry.resolution?.source===filter.source||
      entry.clarify?.source===filter.source||
      entry.candidates.some(candidate=>candidate.source===filter.source));
  }
  if(filter.code){
    items=items.filter(entry=>
      entry.code===filter.code||
      entry.resolution?.code===filter.code||
      entry.clarify?.code===filter.code||
      entry.candidates.some(candidate=>candidate.code===filter.code));
  }
  return {counts:book.counts(),items};
}
