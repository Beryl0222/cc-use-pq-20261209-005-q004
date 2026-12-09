import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Scope } from "../src/scope.js";
import { Ledger } from "../src/ledger.js";
import { Assembly } from "../src/declaration.js";
import { Reader, IntakeError } from "../src/wire.js";
import { review, request, sealCards, verifyCards } from "../src/cards.js";
import { NameBook, nameReport } from "../src/names.js";
import { intake } from "../src/input.js";
import { reportDigest } from "../src/history.js";
import { printable, filterPrint } from "../src/labels.js";
import { ledger, read, wire, temporary } from "./support.js";

const cli=fileURLToPath(new URL("../src/cli.js",import.meta.url));
const samplePath=(name:string)=>fileURLToPath(new URL("../../samples/"+name,import.meta.url));
const loadCodeScope=async()=>new Scope(await read("code-scope"));
const enRequest=()=>request({name:"CodeEn",date:"2026-12-09",locale:"en",booths:["Main","Adj","Guest"]});
const zhRequest=()=>request({name:"CodeZh",date:"2026-12-09",locale:"zh",booths:["Main","Adj","Guest"]});

test("同一机构简码按 source+code 解析到各自产区，旧的全场直写仍然兼容",async()=>{
  const raw=await read("code-scope");
  const scope=new Scope(raw);
  assert.equal(scope.resolveCode("OrgA","SHARE")?.origin,"Hill");
  assert.equal(scope.resolveCode("OrgB","SHARE")?.origin,"Brook");
  assert.equal(scope.resolveCode("OrgA","ADJ")?.origin,"Meadow");
  assert.equal(scope.resolveCode("OrgA","Hill")?.origin,"Hill");
  assert.equal(scope.resolveCode("OrgB","Hill")?.origin,"Hill");
  assert.equal(scope.resolveCode("OrgA","MISSING"),null);
  assert.equal(scope.issued("OrgB","Guest","SHARE","2026-12-09")?.origin,"Brook");
  assert.equal(scope.issued("OrgA","Main","SHARE","2026-12-09")?.maximum,6500);
  assert.equal(new Scope(structuredClone(raw)).digest,scope.digest);

  assert.throws(()=>new Scope({...raw,codebook:[...raw.codebook,{source:"OrgA",code:"SHARE",origin:"Hill"}]}),
    /重复/);
  assert.throws(()=>new Scope({...raw,codebook:[{source:"OrgA",code:"X",origin:"NOPE"}]}),/未知产区/);
  assert.throws(()=>new Scope({...raw,codebook:[{source:"Ghost",code:"X",origin:"Hill"}]}),/未登记/);

  // 兼容其他可能的码表字段命名
  const aliasRaw={...raw,codes:raw.codebook.map((e:any)=>({source:e.source,shortCode:e.code,originId:e.origin}))};
  delete (aliasRaw as any).codebook;
  const aliasScope=new Scope(aliasRaw);
  assert.equal(aliasScope.resolveCode("OrgB","SHARE")?.origin,"Brook");
});

test("完整场景：中文称谓照常签发，台账按机构简码归集重量与准用",async()=>{
  const entries=await read("code-entries");
  const scope=await loadCodeScope();
  const state=ledger(scope,wire(entries),1);
  assert.deepEqual(state.items().map(row=>[row.source,row.value.booth,row.value.lot]),[
    ["OrgA","Main","A1"],["OrgA","Adj","A2"],["OrgB","Guest","B1"],
  ]);
  assert.equal(state.total("Main"),3000);
  assert.equal(state.total("Adj"),1200);
  assert.equal(state.total("Guest"),1250);
  assert.deepEqual(state.records().map(row=>row.status),
    ["accepted","duplicate","accepted","accepted","accepted"]);
  assert.deepEqual(state.names().map(row=>[row.id,row.status,row.resolution?.source,row.resolution?.origin]),[
    ["N-A1","resolved","OrgA","Hill"],
    ["N-X","clarified","OrgB","Brook"],
  ]);

  const zh=review(state,zhRequest());
  assert.equal(zh.passing.length,3);
  assert.deepEqual(zh.passing.map(row=>[row.lot,row.title,row.titleKind,row.code,row.origin]),[
    ["A2","邻坡茶","declared","ADJ","Meadow"],
    ["B1","清溪谷","declared","SHARE","Brook"],
    ["A1","北岭茶","declared","SHARE","Hill"],
  ]);
  assert.deepEqual(zh.hold,[]);
});

test("完整译名且来源澄清后才补英文；同名碰撞不会把实物改挂另一处产地",async()=>{
  const entries=await read("code-entries");
  const state=ledger(await loadCodeScope(),wire(entries),1);
  const en=review(state,enRequest());
  assert.deepEqual(en.passing.map(row=>[row.lot,row.source,row.code,row.origin,row.title,row.titleKind]),[
    ["B1","OrgB","SHARE","Brook","Hill Tea","supplement"],
    ["A1","OrgA","SHARE","Hill","North Ridge Tea","supplement"],
  ]);
  const b1=en.passing.find(row=>row.lot==="B1")!;
  assert.equal(b1.supplementId,"N-X");
  assert.ok(b1.clarifyProof);
  assert.equal(b1.titleProof!.hash,state.names().find(n=>n.id==="N-X")!.proof.hash);
  const a1=en.passing.find(row=>row.lot==="A1")!;
  assert.equal(a1.supplementId,"N-A1");
  assert.equal(a1.clarifyProof,null);
  // 碰撞词 Hill Tea 属于 OrgA/Hill 的登记词，但 B1 仍在 OrgB/Brook 名下
  assert.equal(b1.origin,"Brook");
  assert.ok(!en.passing.some(row=>row.source==="OrgA"&&row.title==="Hill Tea"));
  assert.deepEqual(en.hold.map(row=>[row.lot,row.status]),[["A2","language_missing"]]);

  // 澄清批次日期晚于请求日期时，补发不提前生效
  const early=review(state,request({name:"Early",date:"2026-12-08",locale:"en",booths:["Main","Adj","Guest"]}));
  assert.deepEqual(early.passing.map(row=>row.lot),["A1"]);
  assert.deepEqual(early.hold.map(row=>[row.lot,row.status]),[["A2","language_missing"],["B1","language_missing"]]);

  // 准用过期后即使译名完整也不签发
  const expired=review(state,request({name:"Late",date:"2027-01-01",locale:"en",booths:["Main","Adj","Guest"]}));
  assert.deepEqual(expired.passing.map(row=>row.lot),[]);
  assert.deepEqual(expired.hold.map(row=>[row.lot,row.status]),
    [["A2","expired"],["B1","expired"],["A1","expired"]]);
});

test("两个解释并存的来件只保存原句与候选，澄清前任何英文签都不生效",async()=>{
  const entries=await read("code-entries");
  const namesSeal=entries.findIndex((row:any)=>row.type==="seal"&&row.batch==="Names1");
  const preRows=entries.slice(0,namesSeal+1);
  const state=ledger(await loadCodeScope(),wire(preRows),7);
  const report=nameReport(state.nameBookView(),{});
  assert.deepEqual(report.counts,{resolved:1,ambiguous:1,clarified:0});
  const nx=report.items.find(item=>item.id==="N-X")!;
  assert.equal(nx.status,"ambiguous");
  assert.match(nx.sentence,/两个机构都使用 SHARE/);
  assert.deepEqual(nx.candidates.map(c=>[c.source,c.code,c.origin,c.coincides]),[
    ["OrgA","SHARE","Hill",true],
    ["OrgB","SHARE","Brook",false],
  ]);

  const en=review(state,enRequest());
  assert.deepEqual(en.passing.map(row=>[row.lot,row.title]),[["A1","North Ridge Tea"]]);
  const blocked=en.hold.find(row=>row.lot==="B1")!;
  assert.equal(blocked.status,"translation_ambiguous");
  assert.equal(blocked.blockedBy?.id,"N-X");
  assert.match(blocked.blockedBy!.sentence,/采购台收件原句/);
  assert.deepEqual(blocked.blockedBy!.candidates.map(c=>[c.source,c.code,c.origin]),[
    ["OrgA","SHARE","Hill"],["OrgB","SHARE","Brook"],
  ]);
  assert.deepEqual(en.hold.map(row=>[row.lot,row.status]),[["A2","language_missing"],["B1","translation_ambiguous"]]);

  await temporary(async dir=>{
    const path=join(dir,"pre.seq");
    await writeFile(path,wire(preRows));
    const intakeReport=await intake(path,await loadCodeScope(),1,false);
    const cards=sealCards(intakeReport,enRequest());
    assert.equal(cards.cards.length,1);
    assert.equal(cards.cards[0].lot,"A1");
    assert.equal(cards.held,2);
    assert.ok(!cards.cards.some(card=>card.title==="Hill Tea"));
  });
});

test("源简码与多字节译名跨任意读取块时解释和摘要保持一致",async()=>{
  const data=wire(await read("code-entries"));
  const books=new Set<string>();
  const digests=new Set<string>();
  for(const width of [1,2,3,83,4096]){
    const state=ledger(await loadCodeScope(),data,width);
    books.add(JSON.stringify(state.names()));
    const en=review(state,enRequest());
    digests.add(JSON.stringify(en.passing.map(row=>[row.lot,row.title,row.supplementId])));
  }
  assert.equal(books.size,1);
  assert.equal(digests.size,1);

  await temporary(async dir=>{
    const path=join(dir,"code.seq");
    await writeFile(path,data);
    const reports=await Promise.all([1,83,4096].map(async width=>intake(path,await loadCodeScope(),width,false)));
    const fingerprints=reports.map(reportDigest);
    assert.equal(new Set(fingerprints).size,1);
    assert.deepEqual(reports[0].ledger.names().map(n=>[n.id,n.status]),
      reports[2].ledger.names().map(n=>[n.id,n.status]));
  });
});

test("译名/澄清记录非法或跨批次冲突时整批拒绝且不污染已接收台账",async()=>{
  const scope=await loadCodeScope();
  const good=[
    {type:"open",batch:"Good",source:"OrgA",at:"2026-12-10",version:4},
    {type:"sample",booth:"Main",product:"Tea",origin:"SHARE",lot:"G1",grams:100,
      labels:[{locale:"zh",name:"北岭茶"}]},
    {type:"seal",batch:"Good",expected:1},
  ];
  const run=(rows:unknown[])=>{
    const state=new Ledger(scope);
    const reader=new Reader();
    const assembly=new Assembly(packet=>state.accept(packet));
    reader.push(wire(rows),record=>assembly.push(record));
    return state;
  };
  const ok=run(good);
  assert.equal(ok.items().length,1);

  assert.throws(()=>run([
    {type:"open",batch:"BadCode",source:"OrgA",at:"2026-12-10",version:5},
    {type:"name",id:"BAD1",code:"NOCODE",locale:"en",name:"X",sentence:"原句"},
    {type:"seal",batch:"BadCode",expected:1},
  ]),(error:unknown)=>error instanceof IntakeError&&error.code==="code_unknown");

  assert.throws(()=>run([
    {type:"open",batch:"BadClarify",source:"OrgA",at:"2026-12-10",version:5},
    {type:"clarify",arrival:"GHOST",source:"OrgB",code:"SHARE",reason:"核对"},
    {type:"seal",batch:"BadClarify",expected:1},
  ]),(error:unknown)=>error instanceof IntakeError&&error.code==="clarify_missing");

  assert.throws(()=>run([
    {type:"open",batch:"BadChoice",source:"OrgA",at:"2026-12-10",version:5},
    {type:"name",id:"AMB1",code:"SHARE",locale:"en",name:"Z",sentence:"两个解释"},
    {type:"clarify",arrival:"AMB1",source:"OrgA",code:"ADJ",reason:"选错候选"},
    {type:"seal",batch:"BadChoice",expected:2},
  ]),(error:unknown)=>error instanceof IntakeError&&error.code==="clarify_candidate");

  assert.throws(()=>run([
    {type:"open",batch:"DupName1",source:"OrgA",at:"2026-12-10",version:5},
    {type:"name",id:"DUP",source:"OrgA",code:"SHARE",locale:"en",name:"One",sentence:"s"},
    {type:"seal",batch:"DupName1",expected:1},
    {type:"open",batch:"DupName2",source:"OrgA",at:"2026-12-11",version:6},
    {type:"name",id:"DUP",source:"OrgA",code:"SHARE",locale:"en",name:"Two",sentence:"s"},
    {type:"seal",batch:"DupName2",expected:1},
  ]),(error:unknown)=>error instanceof IntakeError&&error.code==="name_used");

  // 同一 NameBook 草稿在异常后可丢弃，正式台账仍只有好批次
  const state=new Ledger(scope);
  const reader=new Reader();
  const assembly=new Assembly(packet=>state.accept(packet));
  reader.push(wire(good),record=>assembly.push(record));
  assert.throws(()=>reader.push(wire([
    {type:"open",batch:"BadCode2",source:"OrgA",at:"2026-12-11",version:5},
    {type:"name",id:"BAD2",code:"NOCODE",locale:"en",name:"X",sentence:"原句"},
    {type:"seal",batch:"BadCode2",expected:1},
  ]),record=>assembly.push(record)),(error:unknown)=>error instanceof IntakeError&&error.code==="code_unknown");
  assert.equal(state.items().length,1);
  assert.equal(state.records().length,1);
  assert.equal(state.names().length,0);
});

test("中文签与补发英文签各自密封、独立复算，打印只取已确认译名",async()=>{
  await temporary(async dir=>{
    const seq=join(dir,"code.seq");
    await writeFile(seq,wire(await read("code-entries")));
    const scope=await loadCodeScope();
    const report=await intake(seq,scope,5,false);
    const zhCert=sealCards(report,zhRequest());
    const enCert=sealCards(report,enRequest());
    assert.equal(zhCert.cards.length,3);
    assert.equal(enCert.cards.length,2);
    assert.equal(verifyCards(report,zhCert).items,3);
    assert.equal(verifyCards(report,enCert).items,2);
    assert.throws(()=>verifyCards(report,{...enCert,seal:"0".repeat(64)}),/复算不一致/);

    const layout={title:"补发英文展签",request:enRequest()};
    const paper=printable(report,layout);
    assert.equal(paper.printed,2);
    assert.match(paper.html,/Hill Tea/);
    assert.match(paper.html,/North Ridge Tea/);
    assert.match(paper.html,/Brook · 简码 SHARE/);
    assert.match(paper.html,/Hill · 简码 SHARE/);
    const onlyB=filterPrint(report,layout,[{booth:"Guest",source:"OrgB",lot:"B1"}]);
    assert.equal(onlyB.printed,1);
    assert.match(onlyB.html,/Hill Tea/);
    assert.doesNotMatch(onlyB.html,/North Ridge Tea/);
  });
});

test("CLI：names 查询原句候选、seal/verify 两种语言、compare 分块一致、lot 回查证据",async()=>{
  await temporary(async dir=>{
    const seq=join(dir,"code.seq");
    const encoded=JSON.parse(execFileSync(process.execPath,[cli,"encode",
      "--scope",samplePath("code-scope.json"),"--entries",samplePath("code-entries.json"),"--output",seq],{encoding:"utf8"}));
    assert.equal(encoded.receipts,5);

    const names=JSON.parse(execFileSync(process.execPath,[cli,"names",
      "--scope",samplePath("code-scope.json"),"--file",seq],{encoding:"utf8"}));
    assert.deepEqual(names.counts,{resolved:1,ambiguous:0,clarified:1});
    const nx=names.items.find((i:any)=>i.id==="N-X");
    assert.equal(nx.status,"clarified");
    assert.equal(nx.resolution.source,"OrgB");
    assert.equal(nx.candidates.length,2);
    const ambiguous=JSON.parse(execFileSync(process.execPath,[cli,"names",
      "--scope",samplePath("code-scope.json"),"--file",seq,"--status","clarified"],{encoding:"utf8"}));
    assert.equal(ambiguous.items.length,1);

    const zhCert=join(dir,"zh.cert");
    const enCert=join(dir,"en.cert");
    execFileSync(process.execPath,[cli,"seal","--scope",samplePath("code-scope.json"),"--file",seq,
      "--request",samplePath("code-request-zh.json"),"--output",zhCert],{encoding:"utf8"});
    execFileSync(process.execPath,[cli,"seal","--scope",samplePath("code-scope.json"),"--file",seq,
      "--request",samplePath("code-request-en.json"),"--output",enCert],{encoding:"utf8"});
    const zhVerify=JSON.parse(execFileSync(process.execPath,[cli,"verify","--scope",samplePath("code-scope.json"),
      "--file",seq,"--certificate",zhCert],{encoding:"utf8"}));
    const enVerify=JSON.parse(execFileSync(process.execPath,[cli,"verify","--scope",samplePath("code-scope.json"),
      "--file",seq,"--certificate",enCert],{encoding:"utf8"}));
    assert.equal(zhVerify.valid,true);
    assert.equal(zhVerify.items,3);
    assert.equal(enVerify.valid,true);
    assert.equal(enVerify.items,2);

    const compared=JSON.parse(execFileSync(process.execPath,[cli,"compare","--scope",samplePath("code-scope.json"),
      "--file",seq,"--widths","1,83,4096"],{encoding:"utf8"}));
    assert.equal(compared.same,true);

    const lot=JSON.parse(execFileSync(process.execPath,[cli,"lot","--scope",samplePath("code-scope.json"),
      "--file",seq,"--source","OrgB","--booth","Guest","--lot","B1"],{encoding:"utf8"}));
    assert.equal(lot.names.length,1);
    assert.deepEqual(lot.documents.map((d:any)=>{try{const o=JSON.parse(d.text);return o.type+(o.id?":"+o.id:"")+(o.arrival?":"+o.arrival:"");}catch{return "?";}}),
      ["sample","name:N-X","clarify:N-X"]);
    assert.ok(lot.documents[1].text.includes("两个机构都使用 SHARE"));

    const bad=spawnSync(process.execPath,[cli,"names","--scope",samplePath("code-scope.json"),
      "--file",seq,"--status","bogus"],{encoding:"utf8"});
    assert.equal(bad.status,2);
    assert.equal(JSON.parse(bad.stderr).code,"option");
  });
});

test("NameBook 直接单元：最新译名生效、未澄清候选阻塞、克隆草稿互不影响",async()=>{
  const scope=await loadCodeScope();
  const book=new NameBook();
  const start={type:"open" as const,batch:"B",source:"OrgA",at:"2026-12-09",version:1};
  const proof=(from:number)=>({range:{from,to:from+10},body:{from:from+1,to:from+9},hash:"h"+from});
  book.addArrival({value:{type:"name",id:"N1",locale:"en",name:"First",sentence:"s",source:"OrgA",code:"SHARE"},
    proof:proof(0)},start,scope);
  assert.equal(book.effective("OrgA","SHARE","en","2026-12-09")?.name,"First");
  const draft=book.clone();
  draft.addArrival({value:{type:"name",id:"N2",locale:"en",name:"Second",sentence:"s",source:"OrgA",code:"SHARE"},
    proof:proof(100)},start,scope);
  assert.equal(book.effective("OrgA","SHARE","en","2026-12-09")?.name,"First");
  assert.equal(draft.effective("OrgA","SHARE","en","2026-12-09")?.name,"Second");
});

test("兼容别名记录类型与字段：translation/clarification 同样完成机构简码补签",async()=>{
  const scope=await loadCodeScope();
  const rows=[
    {type:"open",batch:"AliasFlow",source:"OrgB",at:"2026-12-09",version:9},
    {type:"sample",booth:"Guest",product:"Grain",origin:"SHARE",lot:"B1",grams:1250,
      labels:[{locale:"zh",name:"清溪谷"}]},
    {type:"translation",arrivalId:"T1",shortCode:"SHARE",lang:"en",translation:"Brook Grain",
      text:"原句：SHARE 译名 Brook Grain"},
    {type:"clarification",target:"T1",org:"OrgB",originCode:"SHARE",detail:"来源确认为乙机构"},
    {type:"seal",batch:"AliasFlow",expected:3},
  ];
  const state=ledger(scope,wire(rows),1);
  const en=review(state,request({name:"Alias",date:"2026-12-09",locale:"en",booths:["Guest"]}));
  assert.equal(en.passing.length,1);
  assert.equal(en.passing[0].lot,"B1");
  assert.equal(en.passing[0].title,"Brook Grain");
  assert.equal(en.passing[0].supplementId,"T1");
  assert.ok(en.passing[0].clarifyProof);
  assert.deepEqual(state.names().map(n=>[n.id,n.status,n.resolution?.source]),
    [["T1","clarified","OrgB"]]);
});
