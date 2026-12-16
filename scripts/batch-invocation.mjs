// Pass escaped arguments verbatim to cmd.exe for Windows batch wrappers.
// Escaping transcribed from cross-spawn 7.0.6 lib/util/escape.js, MIT License,
// Copyright (c) 2018 Made With MOXY Lda <hello@moxy.studio>.
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
// THE SOFTWARE.
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

function cmdArgument(value) {
  const arg = value
    .replace(/(?=(\\+?)?)\1"/g, '$1$1\\"')
    .replace(/(?=(\\+?)?)\1$/, "$1$1");
  return `"${arg}"`.replace(CMD_META, "^$1");
}

export function batchInvocation(
  wrapper,
  args,
  platform = process.platform,
  comspec = process.env.ComSpec || "cmd.exe",
) {
  if (platform !== "win32") return { command: wrapper, args, verbatim: false };
  const line = [
    wrapper.replace(CMD_META, "^$1"),
    ...args.map(cmdArgument),
  ].join(" ");
  return {
    command: comspec,
    args: ["/d", "/s", "/c", `"${line}"`],
    verbatim: true,
  };
}
