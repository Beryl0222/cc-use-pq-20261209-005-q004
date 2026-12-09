import { need, IntakeError } from "./wire.js";
import { distinct, id, language, list, note, object, order, shape } from "./fields.js";
import type { NameArrival } from "./declaration.js";

/**
 * 机构自己的产区简码登记。
 *
 * 同一个 code 可以被多个参展机构使用，每条记录把 (source, code) 绑定到
 * 唯一一项全场产区登记 (origin)。机构可以附带自己已经明确的多语称谓，
 * 未附带的语种回落到产区登记的 canonical 名称。
 */
export interface CodeName {
  locale:string;
  name:string;
}

export interface CodeEntry {
  source:string;
  code:string;
  origin:string;
  names:CodeName[];
}

export interface ResolvedCode {
  source:string|null;
  code:string;
  origin:string;
  product:string;
  names:Map<string,string>;
  scoped:boolean;
}

export interface Candidate {
  source:string|null;
  code:string;
  origin:string;
  product:string;
  names:Record<string,string>;
  /** 来件译名恰好与该候选已登记的同语种称谓相同（碰撞提示，不参与定源）。 */
  coincides:boolean;
}

export interface Interpretation {
  status:"resolved"|"ambiguous";
  candidates:Candidate[];
  resolution:{source:string|null;code:string;origin:string}|null;
}

export interface CodeRegistry {
  resolveCode(source:string,code:string,at?:number):ResolvedCode|null;
  candidatesByCode(code:string):ResolvedCode[];
  allResolved():ResolvedCode[];
}

export function parseCodebook(raw:unknown):CodeEntry[] {
  const rows=list(raw,400,"codebook").map((item,index)=>{
    const at=index;
    const row=shape(item,["source"],["code","origin","names","short","shortCode","codeId","originId","originRef","place"],0);
    const codeRaw=row.code??row.short??row.shortCode??row.codeId;
    const originRaw=row.origin??row.originId??row.originRef??row.place;
    need(typeof codeRaw==="string"&&codeRaw.length>0,"code",0,"简码登记须给出 code");
    need(typeof originRaw==="string"&&originRaw.length>0,"origin",0,"简码登记须对应一项产区登记");
    let names:CodeName[]=[];
    if(row.names!==undefined){
      const parsed=list(row.names,16,"names").map(item=>{
        const nameRow=object(item,["locale","name"]);
        return {locale:language(nameRow.locale),name:note(nameRow.name,"name",120)};
      });
      names=distinct(parsed,r=>r.locale,"names");
      need(names.length,"names",0,"机构简码登记至少包含一个称谓");
    }
    return {source:id(row.source,"source"),code:id(codeRaw,"code"),origin:id(originRaw,"origin"),names};
  });
  distinct(rows,row=>row.source+"/"+row.code,"codebook");
  return rows.sort((a,b)=>order(a.source,b.source)||order(a.code,b.code)||order(a.origin,b.origin));
}

export class CodeIndex {
  private readonly byPair=new Map<string,CodeEntry>();
  private readonly byCode=new Map<string,CodeEntry[]>();

  constructor(entries:CodeEntry[]){
    for(const entry of entries){
      const pair=entry.source+"/"+entry.code;
      need(!this.byPair.has(pair),"code_duplicate",0,"同一机构的产区简码重复登记");
      this.byPair.set(pair,entry);
      const siblings=this.byCode.get(entry.code)??[];
      siblings.push(entry);
      this.byCode.set(entry.code,siblings);
    }
    for(const siblings of this.byCode.values()){
      siblings.sort((a,b)=>order(a.source,b.source)||order(a.origin,b.origin));
    }
  }

  pair(source:string,code:string):CodeEntry|undefined {
    return this.byPair.get(source+"/"+code);
  }

  forCode(code:string):CodeEntry[] {
    return this.byCode.get(code)??[];
  }

  all():CodeEntry[] {
    return [...this.byPair.values()].sort((a,b)=>order(a.source,b.source)||order(a.code,b.code));
  }

  codesForOrigin(source:string,origin:string):string[] {
    return this.all().filter(entry=>entry.source===source&&entry.origin===origin)
      .map(entry=>entry.code).sort(order);
  }
}

function toCandidate(resolved:ResolvedCode,locale:string,incoming:string):Candidate {
  const names:Record<string,string>=Object.create(null) as Record<string,string>;
  for(const [localeKey,name] of resolved.names) names[localeKey]=name;
  return {
    source:resolved.source,
    code:resolved.code,
    origin:resolved.origin,
    product:resolved.product,
    names,
    coincides:resolved.names.get(locale)===incoming,
  };
}

function dedupe(candidates:Candidate[]):Candidate[] {
  const seen=new Set<string>();
  const out:Candidate[]=[];
  for(const candidate of candidates){
    const key=[candidate.source??"",candidate.code,candidate.origin].join("/");
    if(seen.has(key)) continue;
    seen.add(key);
    out.push(candidate);
  }
  return out.sort((a,b)=>order(a.source??"",b.source??"")||order(a.code,b.code)||order(a.origin,b.origin));
}

/**
 * 把一条完整收到的译名来件解释为一组机构简码候选。
 *
 * 定源只依据 (机构, 简码) 的登记绑定；译名文字相同只会标记碰撞，
 * 永远不会反过来把实物改挂到另一家机构的产地。
 */
export function interpretArrival(registry:CodeRegistry,arrival:NameArrival,at=0):Interpretation {
  let resolved:ResolvedCode[]=[];
  if(arrival.source&&arrival.code){
    const hit=registry.resolveCode(arrival.source,arrival.code,at);
    if(hit) resolved=[hit];
  }else if(arrival.code){
    resolved=registry.candidatesByCode(arrival.code);
  }else{
    resolved=registry.allResolved().filter(row=>row.names.get(arrival.locale)===arrival.name);
  }
  const candidates=dedupe(resolved.map(row=>toCandidate(row,arrival.locale,arrival.name)));
  if(!candidates.length){
    throw new IntakeError("code_unknown",at,"译名来件无法对应任何机构的产区简码登记");
  }
  if(candidates.length===1){
    const only=candidates[0];
    return {status:"resolved",candidates,
      resolution:{source:only.source??arrival.source,code:only.code,origin:only.origin}};
  }
  return {status:"ambiguous",candidates,resolution:null};
}
