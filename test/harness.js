/* 浏览器内集成测试：模拟上传 → 识别 → 生成 → 回读校验 */
(async function () {
  var ORIGINAL = 'https://demo.example.edu:4430/signInUseFx?scheduleID=10000001&signInID=200002&rand=1760925013862&stamp=1760925060901&schoolID=1&classroomID=1001&schoolName=%E7%A4%BA%E4%BE%8B%E5%A4%A7%E5%AD%A6';
  var EXPECTED = 'https://demo.example.edu:4430/signInUseFx?scheduleID=10000001&signInID=200002&rand=1760925013862&stamp=2760925060901&schoolID=1&classroomID=1001&schoolName=%E7%A4%BA%E4%BE%8B%E5%A4%A7%E5%AD%A6';

  var report = document.createElement('pre');
  report.id = 'harness-result';
  report.textContent = 'RUNNING';
  document.body.appendChild(report);

  function finish(ok, detail) {
    report.textContent = '###' + (ok ? 'PASS' : 'FAIL') + '### ' + detail;
  }

  function step(name, extra) {
    report.textContent = 'STEP: ' + name + (extra ? ' | ' + extra : '');
  }

  function makeTestImage(text) {
    var qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    var count = qr.getModuleCount();
    var margin = 4;
    var cell = 6;
    var size = (count + margin * 2) * cell;
    var canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#000000';
    for (var y = 0; y < count; y++) {
      for (var x = 0; x < count; x++) {
        if (qr.isDark(y, x)) {
          ctx.fillRect((x + margin) * cell, (y + margin) * cell, cell, cell);
        }
      }
    }
    return canvas;
  }

  function waitFor(condition, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var start = Date.now();
      var timer = setInterval(function () {
        var state = condition();
        if (state === true) { clearInterval(timer); resolve(); return; }
        if (typeof state === 'string') { clearInterval(timer); reject(new Error(state)); return; }
        if (Date.now() - start > timeoutMs) { clearInterval(timer); reject(new Error('timeout')); }
      }, 60);
    });
  }

  try {
    step('start');
    var canvas = makeTestImage(ORIGINAL);
    step('image-built ' + canvas.width + 'x' + canvas.height);
    var blob = await new Promise(function (r) { canvas.toBlob(r, 'image/png'); });
    step('blob ' + (blob && blob.size));
    var file = new File([blob], 'qrcode.png', { type: 'image/png' });
    var dt = new DataTransfer();
    dt.items.add(file);

    var input = document.getElementById('fileInput');
    input.files = dt.files;
    step('files-set ' + input.files.length);
    input.dispatchEvent(new Event('change', { bubbles: true }));
    step('dispatched');

    await waitFor(function () {
      var btn = document.getElementById('genBtn');
      var status = document.getElementById('status').textContent;
      if (!btn.disabled) return true;
      if (/无法处理|未识别|失败/.test(status)) return 'decode failed: ' + status;
      step('waiting', status);
      return false;
    }, 20000);

    step('decode-ok');

    if (!document.getElementById('dzPreview').offsetParent === null) {
      // 仅作兼容判断，不强制
    }

    document.getElementById('genBtn').click();
    await new Promise(function (r) { setTimeout(r, 300); });

    var result = document.getElementById('resultCard');
    if (result.classList.contains('is-hidden')) {
      finish(false, '结果卡片未显示');
      return;
    }

    var qrCanvas = document.getElementById('qrCanvas');
    var ctx = qrCanvas.getContext('2d');
    var data = ctx.getImageData(0, 0, qrCanvas.width, qrCanvas.height);
    var decoded = jsQR(data.data, data.width, data.height, { inversionAttempts: 'attemptBoth' });

    if (!decoded || !decoded.data) { finish(false, '生成的二维码无法被解码'); return; }
    if (decoded.data !== EXPECTED) { finish(false, '生成内容不匹配: ' + decoded.data); return; }

    // 深色像素比例粗检（避免全白画布）
    var dark = 0, total = data.width * data.height;
    for (var i = 0; i < data.data.length; i += 4) {
      if (data.data[i] < 128) dark++;
    }
    var ratio = dark / total;
    if (ratio < 0.15 || ratio > 0.6) { finish(false, '模块占比异常: ' + ratio.toFixed(3)); return; }

    var href = document.getElementById('saveBtn').getAttribute('href') || '';
    if (!/^(blob:|data:image)/.test(href)) { finish(false, '下载链接未就绪: ' + href.slice(0, 30)); return; }

    var visible = document.body.innerText;
    if (/stamp=|example\.edu|scheduleID/.test(visible)) { finish(false, '页面泄露了链接内容'); return; }

    finish(true, '尺寸=' + qrCanvas.width + 'px 深色占比=' + ratio.toFixed(3) + ' 下载=就绪');
  } catch (e) {
    finish(false, '异常: ' + (e && e.message ? e.message : e));
  }
})();
