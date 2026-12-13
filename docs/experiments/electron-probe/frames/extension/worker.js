function reply(msg, sender) {
  return { echo: msg.url, senderUrl: sender.url, tab: sender.tab?.id, frame: sender.frameId };
}

chrome.runtime.onMessage.addListener((msg, sender, send) => {
  send(reply(msg, sender));
});
chrome.runtime.onConnect.addListener(port => {
  port.onMessage.addListener(msg => port.postMessage(reply(msg, port.sender)));
});
