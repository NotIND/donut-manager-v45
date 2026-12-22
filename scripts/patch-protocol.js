'use strict';
// Local compatibility fix for minecraft-protocol 1.68.0 only.
// Background: upstream #1525 and #1541. Do not disable signing or change server policy.
const fs=require('node:fs');
const path=require('node:path');
const {createRequire}=require('node:module');
const marker='// donut-2.3: command acknowledgement compatibility';
const original="        const { acknowledged, acknowledgements } = getAcknowledgements()\n        const canSign = client.profileKeys && client._session\n        const chatPacket = {";
const replacement=`        ${marker}
        const canSign = client.profileKeys && client._session
        const parts = command.split(' ')
        const argument = Object.prototype.hasOwnProperty.call(sliceIndexForMessage, parts[0]) ? sliceIndexForMessage[parts[0]] : undefined
        // Only consume acknowledgements when the packet actually carries them.
        if (mcData.supportFeature('seperateSignedChatCommandPacket') && (!canSign || !argument || parts.length <= argument[1])) {
          client.write('chat_command', { command })
          return
        }
        const { acknowledged, acknowledgements } = getAcknowledgements()
        const chatPacket = {`;
function patch(source){if(source.includes(marker)){if(!source.includes(replacement))throw Error('Unexpected previously patched chat source');return source;}if(source.split(original).length!==2)throw Error('Protocol source differs from reviewed 1.68.0; refusing blind patch.');return source.replace(original,replacement);}
function main(){const req=createRequire(require.resolve('mineflayer/package.json'));const manifest=req.resolve('minecraft-protocol/package.json');if(require(manifest).version!=='1.68.0')throw Error('Expected minecraft-protocol 1.68.0.');const file=path.join(path.dirname(manifest),'src/client/chat.js');const src=fs.readFileSync(file,'utf8'),updated=patch(src);if(src!==updated)fs.writeFileSync(file,updated);console.log('Protocol compatibility patch verified (1.68.0).');}
if(require.main===module)try{main();}catch(e){console.error(e.message);process.exitCode=1;}
module.exports={patch};
