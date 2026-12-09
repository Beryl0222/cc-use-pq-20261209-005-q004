import { createHash } from "node:crypto";
import { count,day,distinct,id,language,list,note,object,order,shape } from "./fields.js";
import { need } from "./wire.js";
import type { Sample,Start } from "./declaration.js";
import { CodeIndex,parseCodebook,type CodeEntry,type ResolvedCode } from "./codes.js";

interface Booth {
  id:string;
  hall:string;
  title:string;
  maximum:number;
}

export interface Origin {
  id:string;
  product:string;
  names:Map<string,string>;
}

interface Permit {
  source:string;
  booth:string;
  origin:string;
  from:string;
  until:string;
  maximum:number;
}

const key=(...values:string[])=>values.join("/");
function ordered<T>(rows:T[],make:(row:T)=>string){
  return rows.sort((a,b)=>order(make(a),make(b)));
}

function booth(raw:unknown):Booth{
  const row=object(raw,["id","hall","title","maximum"]);
  return {id:id(row.id,"booth"),hall:id(row.hall,"hall"),title:note(row.title,"title",150),
    maximum:count(row.maximum,"maximum",0,20_000_000)};
}

function origin(raw:unknown):Origin {
  const row=object(raw,["id","product","names"]);
  const names=distinct(list(row.names,16,"names").map(raw=>{
    const row=object(raw,["locale","name"]);
    return {locale:language(row.locale),name:note(row.name,"name",120)};
  }),r=>r.locale,"names");
  need(names.length,"names",0,"产区必须登记至少一个语言");
  return {id:id(row.id,"origin"),product:id(row.product,"product"),
    names:new Map(ordered(names,r=>r.locale).map(row=>[row.locale,row.name]))};
}

function permit(raw:unknown):Permit{
  const row=object(raw,["source","booth","origin","from","until","maximum"]);
  const from=day(row.from);
  const until=day(row.until);
  need(from<until,"period",0,"准用区间须由较早日期开始");
  return {source:id(row.source,"source"),booth:id(row.booth,"booth"),origin:id(row.origin,"origin"),
    from,until,maximum:count(row.maximum,"maximum",0,20_000_000)};
}

export class Scope {
  private readonly booths:Map<string,Booth>;
  private readonly origins:Map<string,Origin>;
  private readonly permits=new Map<string,Permit[]>();
  private readonly sources=new Set<string>();
  private readonly codeIndex:CodeIndex;
  private readonly codebook:CodeEntry[];
  readonly digest:string;

  constructor(raw:unknown){
    const root=shape(raw,["booths","origins","permits"],["codebook","codes","originCodes"]);
    const booths=ordered(distinct(list(root.booths,150,"booths").map(booth),r=>r.id,"booth"),r=>r.id);
    const origins=ordered(distinct(list(root.origins,400,"origins").map(origin),r=>r.id,"origin"),r=>r.id);
    const permits=ordered(list(root.permits,8000,"permits").map(permit),r=>key(r.source,r.booth,r.origin,r.from));
    const codeSection=root.codebook??root.codes??root.originCodes??[];
    const codebook=parseCodebook(codeSection);
    need(booths.length&&origins.length&&permits.length,"scope",0,"登记必须含展位、产区和准用资料");
    this.booths=new Map(booths.map(row=>[row.id,row]));
    this.origins=new Map(origins.map(row=>[row.id,row]));
    for(const row of permits){
      need(this.booths.has(row.booth)&&this.origins.has(row.origin),"permit",0,"准用资料引用未知产地或展位");
      const id=key(row.source,row.booth,row.origin);
      const list=this.permits.get(id)??[];
      const previous=list.at(-1);
      need(!previous||previous.until<=row.from,"period_overlap",0,"同一准用条件的时段相交");
      list.push(row);
      this.permits.set(id,list);
      this.sources.add(row.source);
    }
    for(const entry of codebook){
      need(this.sources.has(entry.source),"code_source",0,"机构简码引用了未登记准用的机构");
      need(this.origins.has(entry.origin),"code_origin",0,"机构简码引用了未知产区登记");
    }
    this.codebook=codebook;
    this.codeIndex=new CodeIndex(codebook);
    const canonical={
      booths,
      origins:origins.map(row=>({...row,names:[...row.names]})),
      permits,
      codebook:codebook.map(entry=>({...entry,names:entry.names.map(name=>({...name}))})),
    };
    this.digest=createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
  }

  list(){
    return [...this.booths.values()];
  }

  booth(id:string,at=0){
    const row=this.booths.get(id);
    need(row,"booth_unknown",at,"找不到展位");
    return row;
  }

  source(id:string,at:number){
    need(this.sources.has(id),"source_unknown",at,"来件机构未登记");
  }

  /**
   * 把来件里的产区简码按机构自己的码表解析到唯一产区登记。
   * 没有机构码表条目时回退到全场产区 id（旧资料的直接写法）。
   */
  resolveCode(source:string,code:string,at=0):ResolvedCode|null {
    const entry=this.codeIndex.pair(source,code);
    if(entry){
      const place=this.origins.get(entry.origin);
      need(place,"code_origin",at,"机构简码对应的产区登记缺失");
      const names=new Map(place.names);
      for(const item of entry.names) names.set(item.locale,item.name);
      return {source,code,origin:place.id,product:place.product,names,scoped:true};
    }
    const place=this.origins.get(code);
    if(place){
      return {source,code,origin:place.id,product:place.product,names:new Map(place.names),scoped:false};
    }
    return null;
  }

  requireCode(source:string,code:string,at=0):ResolvedCode {
    const resolved=this.resolveCode(source,code,at);
    need(resolved,"code_unknown",at,"机构自己的产区简码没有对应登记");
    return resolved;
  }

  candidatesByCode(code:string):ResolvedCode[] {
    const scoped=this.codeIndex.forCode(code).map(entry=>this.resolveCode(entry.source,entry.code)!);
    if(scoped.length) return scoped;
    const place=this.origins.get(code);
    return place?[{source:null,code,origin:place.id,product:place.product,
      names:new Map(place.names),scoped:false}]:[];
  }

  allResolved():ResolvedCode[] {
    const scoped=this.codeIndex.all().map(entry=>this.resolveCode(entry.source,entry.code)!);
    const global=[...this.origins.values()].map(place=>({source:null,code:place.id,
      origin:place.id,product:place.product,names:new Map(place.names),scoped:false}));
    return [...scoped,...global];
  }

  issued(source:string,booth:string,codeOrOrigin:string,at:string) {
    const resolved=this.resolveCode(source,codeOrOrigin);
    const originId=resolved?.origin??codeOrOrigin;
    return this.permits.get(key(source,booth,originId))?.find(row=>row.from<=at&&at<row.until);
  }

  validate(item:Sample,batch:Start,offset:number){
    const boothInfo=this.booth(item.booth,offset);
    const resolved=this.requireCode(batch.source,item.origin,offset);
    const origin=this.origins.get(resolved.origin)!;
    need(origin.product===item.product,"origin_mismatch",offset,"品类与登记产区不匹配");
    const permission=this.issued(batch.source,item.booth,item.origin,batch.at);
    need(permission,"permit_missing",offset,"对应机构、展位与日期缺少准用依据");
    for(const {locale,name} of item.labels){
      need(resolved.names.get(locale)===name,"label_mismatch",offset,"展签词与机构登记的语言称谓不符");
    }
    return {boothInfo,permission,resolved};
  }

  report(booth:string,at:string){
    const info=this.booth(booth);
    const allowed=[];
    for(const list of this.permits.values()){
      for(const row of list){
        if(row.booth!==booth||row.from>at||row.until<=at) continue;
        const place=this.origins.get(row.origin)!;
        allowed.push({source:row.source,origin:row.origin,maximum:row.maximum,product:place.product,
          codes:this.codeIndex.codesForOrigin(row.source,row.origin),names:[...place.names]});
      }
    }
    return {...info,at,allowed};
  }
}
