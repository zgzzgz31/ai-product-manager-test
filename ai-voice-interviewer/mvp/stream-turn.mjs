// Only a complete, escaped JSON string at the start of the top-level object
// can be used for speculative synthesis. Never play a delta or an HR note.
const leadingReply = /^\s*\{\s*"replyText"\s*:\s*("(?:[^"\\]|\\.)*")\s*,\s*"detectedStyle"\s*:\s*\{\s*"label"\s*:\s*("(?:[^"\\]|\\.)*")/;

export async function readTurnStream(body, onReply) {
  const decoder = new TextDecoder();
  let lineBuffer = '', text = '', prepared = false, complete = false;
  function readLine(line) {
    if (!line.startsWith('data:')) return;
    const raw = line.slice(5).trim();
    if (!raw || raw === '[DONE]') return;
    const event = JSON.parse(raw);
    if (event.error) throw Error('turn_stream_error');
    const choice = event.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason === 'stop') complete = true;
    if (!choice.delta?.content) return;
    text += choice.delta.content;
    if (!prepared && text.length <= 1024) {
      const match = leadingReply.exec(text);
      if (match) {
        prepared = true;
        onReply(JSON.parse(match[1]), JSON.parse(match[2]));
      }
    }
  }
  for await (const chunk of body) {
    lineBuffer += decoder.decode(chunk, {stream:true});
    const lines = lineBuffer.split('\n');
    lineBuffer = lines.pop();
    for (const line of lines) readLine(line);
    if (lineBuffer.length + text.length > 256 * 1024) throw Error('turn_stream_size');
  }
  readLine(lineBuffer + decoder.decode());
  if (!complete) throw Error('turn_stream_incomplete');
  return text;
}
