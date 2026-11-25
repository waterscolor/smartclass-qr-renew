(function () {
  'use strict';

  var MAX_SIDE = 1280;    // 处理分辨率上限，兼顾识别率与手机端速度
  var MIN_SIDE = 800;     // 小图放大后的最短边
  var MAX_UPSCALE = 3;

  var $ = function (id) { return document.getElementById(id); };

  var dropzone = $('dropzone');
  var fileInput = $('fileInput');
  var dzEmpty = $('dzEmpty');
  var dzPreview = $('dzPreview');
  var previewImg = $('previewImg');
  var statusEl = $('status');
  var genBtn = $('genBtn');
  var resultCard = $('resultCard');
  var qrCanvas = $('qrCanvas');
  var saveBtn = $('saveBtn');

  var state = {
    text: null,        // 解码结果仅存于内存，不渲染到页面
    busy: false,
    previewUrl: null,
    downloadUrl: null
  };

  /* ---------------- 状态提示 ---------------- */

  function setStatus(message, type) {
    statusEl.textContent = message;
    statusEl.className = 'status is-visible' + (type ? ' is-' + type : '');
  }

  function clearStatus() {
    statusEl.textContent = '';
    statusEl.className = 'status';
  }

  function fail(message) {
    state.text = null;
    genBtn.disabled = true;
    setStatus(message, 'error');
  }

  /* ---------------- 图片读取 ---------------- */

  function showPreview(file) {
    if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
    state.previewUrl = URL.createObjectURL(file);
    previewImg.src = state.previewUrl;
    dzEmpty.classList.add('is-hidden');
    dzPreview.classList.remove('is-hidden');
    dropzone.classList.add('has-image');
  }

  function loadImage(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      var settled = false;

      // 解码迟迟不回调时兜底，避免界面长期停在"识别中"
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        URL.revokeObjectURL(url);
        reject(new Error('image-timeout'));
      }, 12000);

      img.onload = function () {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ img: img, url: url });
      };
      img.onerror = function () {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        URL.revokeObjectURL(url);
        reject(new Error('image-load-failed'));
      };
      img.src = url;
    });
  }

  /** 缩放绘制到 canvas，透明背景先垫白，避免解码时被判为黑色 */
  function rasterize(img) {
    var w0 = img.naturalWidth || img.width;
    var h0 = img.naturalHeight || img.height;
    var longSide = Math.max(w0, h0);
    var scale = 1;

    if (longSide > MAX_SIDE) {
      scale = MAX_SIDE / longSide;
    } else if (longSide < MIN_SIDE) {
      scale = Math.min(MIN_SIDE / longSide, MAX_UPSCALE);
    }

    var w = Math.max(1, Math.round(w0 * scale));
    var h = Math.max(1, Math.round(h0 * scale));

    var canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;

    var ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);

    return ctx.getImageData(0, 0, w, h);
  }

  /* ---------------- 主流程：上传 → 识别（静默） ---------------- */

  function handleFile(file) {
    if (!file) return;

    if (!/^image\//.test(file.type || '')) {
      setStatus('请上传图片文件，支持 PNG / JPG / WebP', 'error');
      return;
    }

    if (state.busy) return;

    state.busy = true;
    state.text = null;
    genBtn.disabled = true;
    resultCard.classList.add('is-hidden');
    showPreview(file);
    setStatus('正在识别二维码…', 'loading');

    // 先让浏览器完成一次渲染，再执行计算
    requestAnimationFrame(function () {
      setTimeout(function () { decodeFile(file); }, 30);
    });
  }

  function decodeFile(file) {
    loadImage(file).then(function (loaded) {
      var imageData;
      try {
        imageData = rasterize(loaded.img);
      } finally {
        URL.revokeObjectURL(loaded.url);
      }

      var text = QRDecode.decodePixels(jsQR, imageData.data, imageData.width, imageData.height);

      if (!text) {
        fail('未识别到二维码，请换一张更清晰、更完整的图片');
        return;
      }

      var check = QRTransform.rewriteStamp(text);
      if (!check.ok) {
        fail('这张二维码无法处理，请确认上传的是签到二维码');
        return;
      }

      state.text = text;
      genBtn.disabled = false;
      setStatus('已识别，点击下方按钮生成', 'ok');
    }).catch(function () {
      fail('图片读取失败，请重试或换一张图片');
    }).then(function () {
      state.busy = false;
    });
  }

  /* ---------------- 生成二维码 ---------------- */

  function buildQR(text) {
    var qr = qrcode(0, 'M');   // 0 = 自动选择版本，M = 15% 纠错
    qr.addData(text);
    qr.make();

    var count = qr.getModuleCount();
    var margin = 4;            // 静区 4 个模块
    var total = count + margin * 2;
    var target = 1024;
    var cell = Math.max(1, Math.floor(target / total));
    var size = cell * total;

    var canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    var ctx = canvas.getContext('2d');

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#000000';

    for (var y = 0; y < count; y++) {
      var top = (y + margin) * cell;
      var runStart = -1;
      for (var x = 0; x < count; x++) {
        var dark = qr.isDark(y, x);
        if (dark && runStart < 0) {
          runStart = x;
        } else if (!dark && runStart >= 0) {
          ctx.fillRect((runStart + margin) * cell, top, (x - runStart) * cell, cell);
          runStart = -1;
        }
      }
      if (runStart >= 0) {
        ctx.fillRect((runStart + margin) * cell, top, (count - runStart) * cell, cell);
      }
    }

    return canvas;
  }

  function paint(canvas) {
    qrCanvas.width = canvas.width;
    qrCanvas.height = canvas.height;
    var ctx = qrCanvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(canvas, 0, 0);
  }

  function attachDownload(canvas) {
    // 先同步写入，保证生成后立刻可下载
    saveBtn.href = canvas.toDataURL('image/png');
    saveBtn.setAttribute('download', '智慧课堂-新二维码.png');

    if (!canvas.toBlob) return;

    // 再异步升级为 Blob URL（体积更小，移动端保存更稳）
    canvas.toBlob(function (blob) {
      if (!blob) return;
      if (state.downloadUrl) URL.revokeObjectURL(state.downloadUrl);
      state.downloadUrl = URL.createObjectURL(blob);
      saveBtn.href = state.downloadUrl;
    }, 'image/png');
  }

  function generate() {
    if (!state.text) return;

    var result = QRTransform.rewriteStamp(state.text);
    if (!result.ok) {
      setStatus('这张二维码无法处理', 'error');
      return;
    }

    var canvas;
    try {
      canvas = buildQR(result.text);
    } catch (e) {
      setStatus('生成失败，内容超出二维码容量', 'error');
      return;
    }

    paint(canvas);
    attachDownload(canvas);
    resultCard.classList.remove('is-hidden');
    setStatus('已生成，长按图片或点击下方按钮保存', 'ok');

    if (resultCard.scrollIntoView) {
      resultCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  /* ---------------- 事件绑定 ---------------- */

  dropzone.addEventListener('click', function () {
    fileInput.click();
  });

  dropzone.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });

  fileInput.addEventListener('change', function () {
    if (fileInput.files && fileInput.files[0]) {
      handleFile(fileInput.files[0]);
    }
    fileInput.value = '';
  });

  ['dragenter', 'dragover'].forEach(function (type) {
    dropzone.addEventListener(type, function (e) {
      e.preventDefault();
      dropzone.classList.add('is-drag');
    });
  });

  ['dragleave', 'dragend'].forEach(function (type) {
    dropzone.addEventListener(type, function () {
      dropzone.classList.remove('is-drag');
    });
  });

  dropzone.addEventListener('drop', function (e) {
    e.preventDefault();
    dropzone.classList.remove('is-drag');
    var file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) handleFile(file);
  });

  window.addEventListener('dragover', function (e) { e.preventDefault(); });
  window.addEventListener('drop', function (e) { e.preventDefault(); });

  document.addEventListener('paste', function (e) {
    var items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (var i = 0; i < items.length; i++) {
      if (items[i].type && items[i].type.indexOf('image/') === 0) {
        var file = items[i].getAsFile();
        if (file) {
          e.preventDefault();
          handleFile(file);
          return;
        }
      }
    }
  });

  genBtn.addEventListener('click', generate);
})();
