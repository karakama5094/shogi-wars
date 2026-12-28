/* Local smoke test: Playwright is optional, install separately to run this probe. */
const {chromium}=require('playwright');
const http=require('node:http'),fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
  const root=path.resolve(__dirname,'..');
  const wasmPath=process.env.WASM_LOCAL_PATH;
  const artifacts=process.env.UI_ARTIFACTS||'/workspace/shogi-ui-artifacts';
  await fs.mkdir(artifacts,{recursive:true});
  if(!wasmPath)throw Error('Set WASM_LOCAL_PATH to the verified engine WASM file');
  const server=http.createServer(async(req,res)=>{
    try{const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);if(!pathname.startsWith('/shogi-wars/'))throw Error('unknown mount');let filename=path.resolve(root,'.'+pathname.slice('/shogi-wars'.length));
      if(filename!==root&&!filename.startsWith(root+path.sep))throw Error('outside root');
      if((await fs.stat(filename)).isDirectory())filename=path.join(filename,'index.html');
      const body=await fs.readFile(filename),ext=path.extname(filename);
      res.writeHead(200,{'content-type':({'.html':'text/html','.js':'application/javascript','.json':'application/json','.css':'text/css','.wasm':'application/wasm'})[ext]||'text/plain'});res.end(body);
    }catch{res.writeHead(404);res.end('not found');}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try{
    browser=await chromium.launch({headless:true});
    const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    await context.route('https://**',route=>route.abort());
    // Replay the exact SHA-verified npm binary, without relying on external CDN availability.
    await context.route('https://cdn.jsdelivr.net/npm/@mizarjp/yaneuraou.k-p@7.6.3-alpha.0/lib/yaneuraou.k-p.wasm',async route=>{
      await route.fulfill({status:200,contentType:'application/wasm',headers:{'access-control-allow-origin':'*','cross-origin-resource-policy':'cross-origin'},body:await fs.readFile(wasmPath)});
    });
    const page=await context.newPage();page.on('console',msg=>console.log('browser',msg.type(),msg.text()));page.on('pageerror',e=>console.log('PAGEERROR',e.message));
    const url=`http://127.0.0.1:${server.address().port}/shogi-wars/engine-lab/play.html`;
    await page.goto(url);await page.waitForFunction(()=>window.game&&!game.isPreparing,null,{timeout:45000});
    const assertFits=async()=>assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no horizontal page overflow');
    await assertFits();
    assert(await page.evaluate(()=>document.querySelector('main').getBoundingClientRect().top<document.querySelector('.evaluation-panel').getBoundingClientRect().top),'board precedes analysis panels');
    await page.evaluate(()=>scrollTo(0,0));await page.screenshot({path:path.join(artifacts,'mobile-match.png'),fullPage:true});
    await page.evaluate(async()=>{await game.cpu.dispose();game.cpu=null;game.queueAiMove=()=>{};clearInterval(game.timerInterval);});
    const assertHandCounts=async()=>{
      for(const [player,count] of [['sente',12],['gote',2]]){
        await page.evaluate(({player,count})=>{
          game[player+'Hand'].FU=count;
          ui.renderHand(player);
        },{player,count});
        const badge=page.locator('#'+player+'-hand .hand-count-badge');
        assert.equal(await badge.textContent(),String(count));
        await badge.scrollIntoViewIfNeeded();
        assert(await badge.evaluate(el=>{
          const {x,y,width,height}=el.getBoundingClientRect();
          return document.elementFromPoint(x+width/2,y+height/2)===el;
        }),player+' count appears above the piece');
        await page.evaluate(player=>{game[player+'Hand'].FU=0;ui.renderHand(player);},player);
      }
      await page.evaluate(()=>scrollTo(0,0));
    };
    await assertHandCounts();
    const fixture=async(type)=>page.evaluate(type=>{
      game.cancelPendingTasks();game.board=Array.from({length:9},()=>Array(9).fill(null));
      game.board[8][4]={type:'OU',player:'sente'};game.board[0][4]={type:'OU',player:'gote'};
      const fromR=type==='KE'?4:3,fromC=6,toR=2,toC=type==='KE'||type==='KA'?5:6;
      game.board[fromR][fromC]={type,player:'sente'};game.currentTurn='sente';game.playerSide='sente';game.flipped=false;
      game.isGameOver=false;game.isPaused=false;game.isPreparing=false;game.isAssisting=false;
      game.usiMoves=[];game.moveHistory=[];game.boardHistory=[];game.positionHistory=[];game.recordPosition();
      ui.render();ui.handleCellClick(fromR,fromC);ui.handleCellClick(toR,toC);return {toR,toC};
    },type);
    for(const [type,promoted]of Object.entries({FU:'TO',KY:'NY',KE:'NK',GI:'NG',KA:'UM',HI:'RY'})){
      const dest=await fixture(type);assert(await page.locator('#promo-modal').isVisible());
      assert.equal(await page.locator('#promo-piece-name [data-piece-type]').getAttribute('data-piece-type'),promoted);
      assert(await page.locator('#btn-promote-yes').evaluate(el=>el===document.activeElement),'promotion choice receives focus');
      if(type==='KY')await page.screenshot({path:path.join(artifacts,'mobile-promotion.png'),fullPage:false});
      await page.locator('#btn-promote-yes').click();
      assert.equal(await page.evaluate(({toR,toC})=>game.board[toR][toC].type,dest),promoted);
      assert.equal(await page.locator('#promo-modal').isVisible(),false);
      const fits=await page.locator(`main .shogi-piece[data-piece-type="${promoted}"]`).evaluate(el=>{
        const outer=el.getBoundingClientRect(),text=el.querySelector('.piece-text').getBoundingClientRect();
        return text.left>=outer.left&&text.right<=outer.right&&text.top>=outer.top&&text.bottom<=outer.bottom;
      });assert(fits,`${promoted} glyph fits the piece`);
    }
    await fixture('GI');await page.locator('#btn-promote-no').click();assert.equal(await page.evaluate(()=>game.board[2][6].type),'GI');
    // Show all six promoted forms together, then check small phones and flipped orientation.
    await page.evaluate(()=>{for(const [i,type]of ['TO','NY','NK','NG','UM','RY'].entries())game.board[4][i+1]={type,player:'sente'};ui.render();});
    await page.locator('#shogi-board').screenshot({path:path.join(artifacts,'promoted-pieces.png')});
    await page.setViewportSize({width:320,height:740});await assertFits();
    await fixture('KE');await page.screenshot({path:path.join(artifacts,'small-promotion.png'),fullPage:false});await page.locator('#btn-promote-yes').click();
    await page.evaluate(()=>ui.toggleFlip());assert(await page.locator('main [data-piece-type="NK"]').evaluate(el=>el.classList.contains('gote')));
    await page.setViewportSize({width:1280,height:900});await assertFits();await fixture('HI');await page.screenshot({path:path.join(artifacts,'desktop-promotion.png'),fullPage:false});
    await page.locator('#btn-promote-no').click();
    await page.goto(url.replace('engine-lab/play.html',''),{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>window.game);
    assert.equal(await page.locator('#shogi-board .board-cell').count(),81);assert.equal(await page.evaluate(()=>game.cpu),null);
    await assertHandCounts();
    console.log('Six promoted forms, both promotion choices, focus, glyph bounds, 320/390/1280 widths, flipped pieces, normal board and hand counts in both modes passed');
  }finally{if(browser)await browser.close();server.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
