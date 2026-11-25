/**
 * stamp 改写规则。
 * 仅处理 URL 查询参数中第一个 stamp= 后的首位字符：1 -> 2。
 * 其余参数、排序、百分号编码原样保留，不做 URL 解码/再编码。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.QRTransform = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 匹配 ?stamp=1 或 &stamp=1，只吃掉紧随其后的那一位数字
  var STAMP_RE = /([?&]stamp=)(\d)/;

  /**
   * @param {string} text 解码得到的原始链接
   * @returns {{ok:boolean, text?:string, reason?:string}}
   */
  function rewriteStamp(text) {
    if (typeof text !== 'string' || !text) {
      return { ok: false, reason: 'empty' };
    }

    var trimmed = text.trim();
    if (!/^https?:\/\//i.test(trimmed)) {
      return { ok: false, reason: 'not-url' };
    }

    var match = trimmed.match(STAMP_RE);
    if (!match) {
      return { ok: false, reason: 'no-stamp' };
    }

    if (match[2] !== '1') {
      // 约定：stamp 首位恒为 1；万一不是，保持原样，避免生成无效链接
      return { ok: false, reason: 'stamp-not-one' };
    }

    // 只替换首个匹配，且仅替换那一位字符
    var out = trimmed.replace(STAMP_RE, function (whole, prefix) {
      return prefix + '2';
    });

    return { ok: true, text: out };
  }

  return { rewriteStamp: rewriteStamp };
});
