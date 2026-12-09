# 展签来源复核台

离线检查采用合成资料的展位、样品、准用范围与展签。在展会上可用于归档演示。样例不表示真实产品、许可或认证。

```sh
npm ci
npm run build
npm test
npm run acceptance
npm start -- encode --scope samples/scope.json --entries samples/entries.json --output /tmp/exhibit.seq
npm start -- review --scope samples/scope.json --file /tmp/exhibit.seq --request samples/request.json
```

源文件采用 UTF-8 JSON 文本序列。每条以 ASCII RS（0x1e）开头，紧接 JSON 对象，外部以 LF 结束。允许对象内部换行。原文范围是从零起算的半开区间。外层对象严格解析，重复键、无效文字、序列中断保留源位置，单条最大 64 KiB。

批次由 open、样品或撤样记录、seal 或 abandon 组成。封口计数须与实际记录一致；未封口的材料不能加入台账。新批次日期按已确认收件顺序递增或相等，来源版次递增。重传的内容需与已接收批次相同。样品记录注明来源、展位、产区、批号、重量及约定的多语称谓。只有合法来件才能生成展卡，撤样不擦除历史依据。

可用 `compare --widths 1,83,4096` 复算不同读取边界。`inspect --salvage yes` 排查坏尾，不能用于正式签样。`seal` 将完整展签保存到新路径，`verify` 可核对原输入和原许可。查样品用 `lot`，按源字节反查用 `locate`。收件清单通过 `receiving` 核对，均匹配时使用 `close-receiving` 留档。盘点用 `reconcile`，按日期对照及现场查询可使用 `changes`、`tour` 等，运行 `npm start -- --help` 查看命令。

## 机构自己的产区简码与晚到英文译名

两个机构可能使用同一个产区简码，但登记实物来自两处。码表必须按机构命名空间解析，不能使用全场唯一的简码对照表：scope 在 `booths`、`origins`、`permits` 之外可选 `codebook`，每条把 `(source, code)` 绑定到唯一 `origin` 产区登记，并可附带该机构已明确的称谓；没有 `codebook` 条目时仍按旧写法把 `origin` 当作全场产区 id。

```json
"codebook": [
  { "source": "OrgA", "code": "SHARE", "origin": "Hill",  "names": [{"locale":"zh","name":"北岭茶"}] },
  { "source": "OrgB", "code": "SHARE", "origin": "Brook", "names": [{"locale":"zh","name":"清溪谷"}] }
]
```

样品记录里的 `origin` 对新资料就是机构简码；收件校验、重量与准用归集、领签时的准用判断都先经 `(source, code)` 解析到 canonical 产区，因此同名简码不会把甲机构的实物补成乙机构的产地。相邻展位使用的其他简码（如 `ADJ -> Meadow`）不参与本次澄清，保持原登记。

英文译名作为同一 RS 序列中的新记录晚到，同样走分帧、严格解析与任意分块重组：

- `{"type":"name","id":"N-A1","source":"OrgA","code":"SHARE","locale":"en","name":"North Ridge Tea","sentence":"原句"}`：来源与简码唯一确认，状态 `resolved`。
- `{"type":"name","id":"N-X","code":"SHARE","locale":"en","name":"Hill Tea","sentence":"原句（来源待核）"}`：未给出来源，或同一简码在码表中有多个机构候选时，状态 `ambiguous`，只保存原句与全部候选（含译名文字是否与某候选已登记词相同的碰撞标记），**不会**让任何英文签提前生效。
- `{"type":"clarify","arrival":"N-X","source":"OrgB","code":"SHARE","reason":"来源核对说明"}`：把该来件钉到候选之一，状态 `clarified`，并保留澄清字节证据。

领签规则：请求 `locale:"zh"` 时，样品记录中先前明确的中文称谓照常签发（`titleKind:"declared"`，证据为样品记录）。请求 `locale:"en"` 时，只有完整收到且已确认 `(机构, 简码)`、对应唯一产区登记、并且该实物在请求日期仍有有效准用的译名，才为那一件 lot 补英文（`titleKind:"supplement"`，卡片带 `titleProof` 译名记录哈希与 `clarifyProof` 澄清记录哈希）；存在未澄清候选的 lot 进入 `hold`，状态为 `translation_ambiguous` 并附原句与候选；其余缺词为 `language_missing`。译名文字碰巧与另一家相同只标记碰撞，绝不参与定源。

现场查询来件原句与候选：

```sh
npm start -- names --scope samples/code-scope.json --file /tmp/code.seq
npm start -- names --scope samples/code-scope.json --file /tmp/code.seq --status ambiguous --code SHARE
```

完整演示资料为 `samples/code-scope.json`、`samples/code-entries.json`（含重传、直接译名、歧义来件与澄清批次）、`samples/code-request-zh.json`、`samples/code-request-en.json`、`samples/code-request-en-early.json` 与 `samples/code-expected.json`：

```sh
npm start -- encode --scope samples/code-scope.json --entries samples/code-entries.json --output /tmp/code.seq
npm start -- review --scope samples/code-scope.json --file /tmp/code.seq --request samples/code-request-zh.json
npm start -- review --scope samples/code-scope.json --file /tmp/code.seq --request samples/code-request-en.json
npm start -- seal --scope samples/code-scope.json --file /tmp/code.seq --request samples/code-request-zh.json --output /tmp/code-zh.cert
npm start -- seal --scope samples/code-scope.json --file /tmp/code.seq --request samples/code-request-en.json --output /tmp/code-en.cert
npm start -- verify --scope samples/code-scope.json --file /tmp/code.seq --certificate /tmp/code-zh.cert
npm start -- verify --scope samples/code-scope.json --file /tmp/code.seq --certificate /tmp/code-en.cert
npm start -- compare --scope samples/code-scope.json --file /tmp/code.seq --widths 1,83,4096
npm start -- lot --scope samples/code-scope.json --file /tmp/code.seq --source OrgB --booth Guest --lot B1
```

中文签与英文补签是各自独立的密封证书，分别有自己的 `seal`，都可对同一原件与 scope 复算；`lot` 回查会按顺序返回样品、撤样（如有）、译名来件与澄清记录的原始字节，使先前中文签和后来英文签各自可查。新增行为由 `tests/origin-codes.test.ts` 覆盖。
