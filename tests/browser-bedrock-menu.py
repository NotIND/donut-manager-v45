"""Optional Chromium smoke test; needs Python Playwright and Chromium.
Uses the real dashboard CSS and menu render functions, with a mock account/API.
No Minecraft connection, credentials, or external web requests.
"""
from pathlib import Path
from playwright.sync_api import sync_playwright
root = Path(__file__).resolve().parents[1]
html = (root / 'public/index.html').read_text()
# Use the exact menu element, not an approximation of its markup.
menu = html.split('<dialog id="gameMenuDialog"', 1)[1].split('</dialog>', 1)[0]
css = (root / 'public/style.css').read_text()
js = (root / 'public/app.js').read_text().split('// Menus are server-driven, not inferred from command text. All actions are manual.', 1)[1]
setup = '''const $=id=>document.getElementById(id);
const el=(tag,text,cls)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;};
let state={accounts:[{id:'test',edition:'bedrock',name:'Test bot',status:'ONLINE',gameMenu:{kind:'bedrock-container',token:'t1',rev:'r1',title:'Settings',slots:Array.from({length:54},(_,index)=>[0,4,8,9,14,18,26,31,40,49,53].includes(index)?{index,name:'Setting '+index+' · Friends/Followed',item:'ID '+index,count:1,lore:['Click to toggle'],disabled:false}:{index,disabled:true})}}]};
const account=id=>state.accounts.find(x=>x.id===id);let chatId=null;
const url=(id,a)=>id+'/'+a;
window.sent=[];async function api(route,method,body){window.sent.push({route,method,body});return {status:'submitted'};}
async function refresh(){};function say(){};
'''
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
    for width in (360, 390, 800):
        page = browser.new_page(viewport={'width':width,'height':800})
        page.set_content('<!doctype html><html><head><style>'+css+'</style></head><body><dialog id="chatDialog"></dialog><button id="chatGameMenu"></button><dialog id="gameMenuDialog"'+menu+'</dialog></body></html>')
        page.add_script_tag(content=setup+js+"\nopenGameMenu('test');")
        assert page.locator('#gameMenuDialog').is_visible()
        assert page.locator('.game-menu-item').count()==54
        assert page.locator('.game-menu-item:not(.game-menu-empty-slot):visible').count()==11
        if width<=680:
            assert page.locator('.game-menu-empty-slot:visible').count()==0
            assert page.locator('#gameMenuDialog').evaluate('(e)=>e.scrollWidth<=e.clientWidth+1')
            assert page.locator('#gameMenuItems').evaluate('(e)=>e.scrollWidth<=e.clientWidth+1')
        page.get_by_role('button',name='Setting 53 · Friends/Followed Slot 53 · ID 53 ×1 Click to toggle').click()
        page.wait_for_function('window.sent.length===1')
        assert page.evaluate('window.sent[0].body.index')==53
        assert page.evaluate('window.sent[0].body.token')=='t1'
        page.close()
        print(f'{width}px: all occupied slots reachable; slot 53 submitted with original index.')
    page = browser.new_page(viewport={'width':390,'height':800})
    page.set_content('<!doctype html><html><head><style>'+css+'</style></head><body><dialog id="chatDialog"></dialog><button id="chatGameMenu"></button><dialog id="gameMenuDialog"'+menu+'</dialog></body></html>')
    page.add_script_tag(content=setup+js+"\nstate.accounts.push({id:'second',name:'Second bot',edition:'bedrock',status:'ONLINE',gameMenu:{kind:'bedrock',token:'second-token',title:'Second Settings',buttons:['Toggle']}});chatId='second';$('chatDialog').showModal();syncGameMenu();")
    assert page.locator('#gameMenuTitle').inner_text()=='Second Settings'
    page.get_by_role('button',name='Toggle').click()
    page.wait_for_function('window.sent.length===1')
    assert page.evaluate('window.sent[0].route')=='second/menu'
    assert page.evaluate('window.sent[0].body.token')=='second-token'
    page.close()
    print('Two simultaneous menus: open chat selects the second account and submits only to it.')
    browser.close()
