// Chrome 拡張機能 + パソコン用の verEve(ネイティブメッセージングのホスト)の通しの試験(実装メモ §8.5)。
// Linux の Chromium(Playwright)で動かす。Windows の Chrome では試していない。
//
// 使い方(desktop/engine で `cargo build` した後):
//   S=<作業用の空のフォルダ>; mkdir -p $S/shared/営業 $S/ud
//   export VEREVE_DESK_HOME=$S/home
//   target/debug/vereve-desk setup $S/shared 佐藤
//   target/debug/vereve-desk native-manifest $S/ud/NativeMessagingHosts   # Chromium は <user-data-dir>/NativeMessagingHosts を見る
//   cp tests/fixtures/sample.xlsx $S/shared/営業/見積書.xlsx
//   node ../scripts/extension-e2e.js $S $PWD/target/debug/vereve-desk $PWD/../chrome-extension
//   pkill -f "vereve-desk run"   # 試験の後、ホストが起動した常駐を止める
//
// 確かめること: 拡張機能の ID が固定の開発用 ID になる、ホストが常駐を起動して番号を渡す、ホーム(popup)の表示、
// `vereve-desk show`(右クリックの項目が呼ぶもの)で拡張機能の版の画面のタブが開く、戻す、共有する、ふつうのウェブページからは API を読めない。
const {chromium}=require('playwright');
const {execFileSync,execFile}=require('child_process');
const fs=require('fs');
const [S,B,EXT]=process.argv.slice(2);
(async()=>{
  const ctx=await chromium.launchPersistentContext(S+'/ud',{channel:'chromium',headless:true,deviceScaleFactor:2,viewport:{width:1100,height:760},
    args:[`--disable-extensions-except=${EXT}`,`--load-extension=${EXT}`]});
  let sw=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker');
  const id=new URL(sw.url()).host; console.log('ext id',id);
  // 保存を 2 回
  await new Promise(r=>setTimeout(r,4000));
  const f=S+'/shared/営業/見積書.xlsx';
  for(let i=0;i<2;i++){ const b=fs.readFileSync(f); fs.writeFileSync(f, Buffer.concat([b.subarray(0,b.length), Buffer.from([])])); fs.appendFileSync(S+'/shared/営業/メモ.txt','line '+i+'\n'); await new Promise(r=>setTimeout(r,2500)); }
  const p=await ctx.newPage(); await p.setViewportSize({width:380,height:700});
  await p.goto(`chrome-extension://${id}/popup.html`); await p.waitForSelector('ul.files li',{timeout:20000});
  console.log('popup:', (await p.textContent('main')).slice(0,300));
  await p.screenshot({path:S+'/popup.png'});
  // 右クリックの代わり: show を呼ぶ → 拡張機能のタブが開くはず
  const before=ctx.pages().length;
  execFileSync(B,['show',S+'/shared/営業/メモ.txt'],{env:{...process.env,VEREVE_DESK_NO_BROWSER:'1'}});
  const vp=await ctx.waitForEvent('page',{timeout:10000});
  await vp.waitForSelector('table tr:nth-child(2)',{timeout:20000});
  console.log('versions url',vp.url());
  console.log('rows',await vp.locator('table tr').count());
  await vp.screenshot({path:S+'/versions.png',fullPage:true});
  // 一番古い版に戻す
  const btns=vp.locator('button:has-text("この版に戻す")'); console.log('restore buttons',await btns.count());
  await btns.last().click(); await vp.waitForSelector('.card.ok',{timeout:10000});
  console.log('after restore:', await vp.textContent('.card.ok'));
  console.log('file now:', JSON.stringify(fs.readFileSync(S+'/shared/営業/メモ.txt','utf8')));
  // 書き出し(API だけ確かめる)
  const r=await vp.evaluate(async()=>{const res=await api('/api/status');return (await res.json()).unpublished});
  console.log('unpublished',r);
  // 共有
  await p.reload(); await p.click('button.primary'); await p.waitForSelector('.card.ok'); console.log('publish:',await p.textContent('.card.ok'));
  // ふつうのウェブページから API は読めない
  const wp=await ctx.newPage(); await wp.goto('about:blank');
  const rt=JSON.parse(fs.readFileSync(process.env.VEREVE_DESK_HOME+'/runtime.json'));
  const web=await wp.evaluate(async(u)=>{try{const r=await fetch(u);return 'read:'+r.status}catch(e){return 'blocked:'+e.message}}, `http://127.0.0.1:${rt.port}/api/status?t=${rt.token}`);
  console.log('web page fetch:',web);
  await ctx.close();
})().catch(e=>{console.error(e);process.exit(1)});
