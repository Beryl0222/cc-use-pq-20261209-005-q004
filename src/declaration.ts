import { count,day,id,language,list,note,object,distinct,shape } from "./fields.js";
import { need,type Range,type Record } from "./wire.js";

export interface Label {
  locale:string;
  name:string;
}

export interface Sample {
  type:"sample";
  booth:string;
  product:string;
  origin:string;
  lot:string;
  grams:number;
  labels:Label[];
}

export interface Notice {
  type:"withdraw";
  booth:string;
  lot:string;
  reason:string;
}

/**
 * 晚到的完整译名来件。source/code 可以缺省：缺省时按简码在机构码表中
 * 枚举候选，出现两个及以上解释时进入 ambiguous，等待 clarify。
 */
export interface NameArrival {
  type:"name";
  id:string;
  locale:string;
  name:string;
  sentence:string;
  source:string|null;
  code:string|null;
}

/** 现场来源澄清：把一条 ambiguous 译名钉到具体机构的具体简码登记。 */
export interface Clarification {
  type:"clarify";
  arrival:string;
  source:string;
  code:string;
  reason:string;
}

export interface Start {
  type:"open";
  batch:string;
  source:string;
  at:string;
  version:number;
}

export interface Close {
  type:"seal" | "abandon";
  batch:string;
  expected:number;
}

export type Entry=Sample|Notice|NameArrival|Clarification;
export type Message=Entry|Start|Close;

export interface Provenance {
  range:Range;
  body:Range;
  hash:string;
}

export interface Located<T> {
  value:T;
  proof:Provenance;
}

function labels(raw:unknown,at:number){
  const rows=list(raw,16,"labels",at).map(item=>{
    const row=object(item,["locale","name"],at);
    return {locale:language(row.locale,at),name:note(row.name,"name",120,at)};
  });
  need(rows.length,"labels",at,"至少登记一个语言的标注");
  return distinct(rows,row=>row.locale,"labels",at);
}

export function fromRecord(record:Record):Located<Message>{
  const at=record.body.from;
  const raw=record.value as {type?:unknown} | null;
  const declared=raw?.type;
  const type=declared==="translate"||declared==="translation"||declared==="translation_name"
    ? "name"
    : declared==="clarification"||declared==="resolve"||declared==="confirm"
      ? "clarify"
      : declared;
  const pick=(row:{[name:string]:unknown},keys:string[])=>{
    for(const key of keys){
      const value=row[key];
      if(value!==undefined&&value!==null) return value;
    }
    return undefined;
  };
  let value:Message;
  switch(type){
    case "open":{
      const row=object(raw,["type","batch","source","at","version"],at);
      value={type,batch:id(row.batch,"batch",at),source:id(row.source,"source",at),
        at:day(row.at,at),version:count(row.version,"version",1,1_000_000,at)};
      break;
    }
    case "sample":{
      const row=object(raw,["type","booth","product","origin","lot","grams","labels"],at);
      value={type,booth:id(row.booth,"booth",at),product:id(row.product,"product",at),
        origin:id(row.origin,"origin",at),lot:id(row.lot,"lot",at),
        grams:count(row.grams,"grams",1,1_000_000,at),labels:labels(row.labels,at)};
      break;
    }
    case "withdraw":{
      const row=object(raw,["type","booth","lot","reason"],at);
      value={type,booth:id(row.booth,"booth",at),lot:id(row.lot,"lot",at),reason:note(row.reason,"reason",180,at)};
      break;
    }
    case "name":{
      const row=shape(raw,["type"],["id","locale","name","sentence","source","code",
        "nameId","arrivalId","lang","translation","word","title","text","original","sourceText","quote",
        "org","institution","shortCode","originCode","codeId","short"],at);
      const idRaw=pick(row,["id","nameId","arrivalId"]);
      const localeRaw=pick(row,["locale","lang"]);
      const nameRaw=pick(row,["name","translation","word","title"]);
      const sentenceRaw=pick(row,["sentence","text","original","sourceText","quote"]);
      const sourceRaw=pick(row,["source","org","institution"]);
      const codeRaw=pick(row,["code","shortCode","originCode","codeId","short"]);
      need(typeof idRaw==="string"&&idRaw.length>0,"name_id",at,"译名来件须有编号");
      need(typeof localeRaw==="string"&&localeRaw.length>0,"language",at,"译名来件须有语种");
      need(typeof nameRaw==="string"&&nameRaw.trim().length>0,"name",at,"译名来件须有完整译名");
      need(typeof sentenceRaw==="string"&&sentenceRaw.trim().length>0,"sentence",at,"译名来件须保留原句");
      const source=sourceRaw===undefined?null:id(sourceRaw,"source",at);
      const code=codeRaw===undefined?null:id(codeRaw,"code",at);
      value={type:"name",id:id(idRaw,"name_id",at),locale:language(localeRaw,at),
        name:note(nameRaw,"name",120,at),sentence:note(sentenceRaw,"sentence",500,at),source,code};
      break;
    }
    case "clarify":{
      const row=shape(raw,["type"],["source","code","reason","arrival","name","id","target","ref",
        "note","detail","shortCode","originCode","codeId","short","org","institution"],at);
      const target=pick(row,["arrival","target","ref","name","id"]);
      const sourceRaw=pick(row,["source","org","institution"]);
      const codeRaw=pick(row,["code","shortCode","originCode","codeId","short"]);
      const reasonRaw=pick(row,["reason","note","detail"]);
      need(typeof target==="string"&&target.length>0,"clarify_target",at,"澄清须指向一条译名来件编号");
      need(typeof sourceRaw==="string"&&sourceRaw.length>0,"source",at,"澄清须指明机构");
      need(typeof codeRaw==="string"&&codeRaw.length>0,"code",at,"澄清须指明机构简码");
      need(typeof reasonRaw==="string"&&reasonRaw.trim().length>0,"reason",at,"澄清须附说明");
      value={type:"clarify",arrival:id(target,"name_id",at),source:id(sourceRaw,"source",at),
        code:id(codeRaw,"code",at),reason:note(reasonRaw,"reason",180,at)};
      break;
    }
    case "abandon":
    case "seal":{
      const row=object(raw,["type","batch","expected"],at);
      value={type,batch:id(row.batch,"batch",at),expected:count(row.expected,"expected",0,2048,at)};
      break;
    }
    default:
      need(false,"type",at,"未知的声明种类");
  }
  return {value,proof:{range:record.bytes,body:record.body,hash:record.hash}};
}

interface Active {
  start:Located<Start>;
  records:Located<Entry>[];
}

export interface Packet extends Active {
  end:Located<Close>;
  bytes:Range;
}

export class Assembly {
  private active:Active|undefined;

  constructor(private readonly received:(item:Packet)=>void) {}

  push(raw:Record){
    const {value,proof}=fromRecord(raw);
    const at=proof.range.from;
    if(value.type==="open"){
      need(!this.active,"open",at,"上一份声明仍未封口");
      this.active={start:{value,proof},records:[]};
      return;
    }
    const packet=this.active;
    need(packet,"open",at,"声明需要先建立批次");
    if(value.type==="sample"||value.type==="withdraw"||value.type==="name"||value.type==="clarify"){
      need(packet.records.length<2048,"entries",at,"批次条目超过容量");
      packet.records.push({value,proof});
      return;
    }
    need(value.batch===packet.start.value.batch,"batch",at,"封口与声明批次不符");
    need(value.expected===packet.records.length,"count",at,"封口计数不一致");
    this.received({...packet,end:{value,proof},bytes:{from:packet.start.proof.range.from,to:proof.range.to}});
    this.active=undefined;
  }

  finish(at:number){
    need(!this.active,"open",at,"文件结束时批次尚未封口");
  }
}
