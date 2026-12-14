// Stand-in for @jridgewell/gen-mapping inside the bundled TypeScript converter (sucrase).
// DanDroid never asks sucrase for source maps, so this is never called; the real
// package would bring TextDecoder, which the phone's Node.js doesn't have.
const none = () => {
  throw new Error("Source maps aren't available in DanDroid's engine.");
};
module.exports = { GenMapping: function GenMapping() { none(); }, maybeAddSegment: none, setSourceContent: none, toEncodedMap: none };
