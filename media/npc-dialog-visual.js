(function () {
  'use strict';

  const vscode = acquireVsCodeApi();
  const elements = Object.fromEntries([
    'functionTitle', 'fileTitle', 'engineBadge', 'zoomOut', 'zoomIn', 'zoomReset', 'zoomValue', 'zoomFit', 'zoomOrigin',
    'canvasDiagnosticsToggle', 'previewBackButton',
    'emptyRun', 'showLayout',
    'runMode', 'layoutMode', 'presetSection', 'presetList', 'presetName', 'presetSave', 'presetLoad', 'presetDelete', 'reroll',
    'layerSection', 'layerSearch', 'layerList', 'layerCount', 'elementOrigin', 'originField',
    'animationToggle', 'playback', 'playPrevious', 'playNext', 'playToggle', 'playFrame', 'playIndex', 'playRate', 'playLoop', 'playSource',
    'undoButton', 'redoButton', 'reloadButton', 'applyButton', 'saveButton', 'statusBanner',
    'offsetBar', 'offsetSource', 'offsetX', 'offsetY', 'saveOffsets', 'offsetHelp', 'sceneCount',
    'resetPreview', 'sceneList', 'previewInputSection', 'previewInputList', 'previewInputSearch',
    'conditionSection', 'conditionText', 'variableSection', 'variableList', 'changeSection', 'changeList',
    'sceneTitle', 'canvasSize', 'coordinateReadout',
    'actUiPreviewPanel', 'actUiPreviewCount', 'actUiPreviewList',
    'canvasViewport', 'canvasStage', 'dialogCanvas', 'selectionState', 'emptyInspector',
    'elementInspector', 'elementToken', 'elementDescription', 'elementX', 'elementY', 'sourceX',
    'sourceY', 'coordinateMode', 'elementText', 'elementLocalPreview', 'elementLocalPreviewValue',
    'elementLocalPreviewState', 'assetState', 'elementParameters', 'elementWarning', 'locateButton', 'elementSourcePath',
    'patchButton', 'rawStatement', 'sceneWarningsSection', 'sceneWarnings',
    'unsupportedSection', 'unsupportedList', 'toast',
  ].map(id => [id, document.getElementById(id)]));

  let model = null;
  const lockedLayers = new Set();
  const hiddenLayers = new Set();
  function isRunMode() { return model?.previewMode === 'run'; }
  function isLayerLocked(id) { return lockedLayers.has(id); }
  function refreshPlaybackUI() {
    const info = playbackInfo();
    elements.animationToggle.classList.toggle('hidden', !info.count);
    const open = info.count && elements.animationToggle.getAttribute('aria-expanded') === 'true';
    elements.playback.classList.toggle('hidden', !open);
    if (!open) return;
    elements.playToggle.textContent = info.paused ? '播放' : '暂停';
    elements.playRate.value = String(info.rate);
    elements.playLoop.checked = info.loop;
    elements.playFrame.max = String(info.count);
    elements.playFrame.value = String(info.frame);
    elements.playIndex.textContent = `${info.frame}/${info.count}`;
    const state = info.status === 'blank' ? ' · 透明' : info.status === 'missing' ? ' · 缺失' : '';
    elements.playSource.textContent = `${info.archiveLabel || '帧 ' + info.index} · 偏移 ${info.offsetX ?? '—'}, ${info.offsetY ?? '—'}${state}`;
  }
  let componentState = null;
  let currentPageId = '';
  let selectedElementId = '';
  let zoom = 1;
  let canvasInsetX = 0;
  let canvasInsetY = 0;
  let showCanvasDiagnostics = false;
  let conflict = false;
  let drafts = new Map();
  let templateDraftKeys = new Map();
  let templateDraftOwners = new Map();
  let history = [];
  let historyIndex = 0;
  let drag = null;
  let suppressedRuntimeActionClick = null;
  let toastTimer = 0;
  let previewConditions = new Map();
  let lastPreviewRevision = -1;
  let lastDirtyState = false;
  let animationTimers = [];
  let dialogTooltip = null;
  let expandedMenuIds = new Set();
  let menuSelections = new Map();
  let listScrollOffsets = new Map();
  let listHorizontalOffsets = new Map();
  let listScrollDrag = null;
  let toggleStates = new Map();
  let sliderStates = new Map();
  let inputStates = new Map();
  let localTextPreviewValues = new Map();
  let runtimeActionStates = new Map();
  let countdownStates = new Map();
  let animationStates = new Map();
  const playbackTracks = new Map();
  const playback = { paused: false, rate: 1, loop: false, timer: 0, lastTime: 0 };
  let itemLightStates = new Map();
  let renderGeneration = 0;
  const showPositionedSubtreeCache = new WeakMap();
  const clientAtlasRefreshers = new WeakMap();

  bindEvents();
  vscode.postMessage({ type: 'ready' });

  window.addEventListener('message', event => {
    const message = event.data || {};
    if (message.type === 'model') {
      if ((Number(message.previewRevision) || 0) < lastPreviewRevision) return;
      updatePresets(message.presets || []);
      loadModel(
        message.model,
        message.geeOffsetHelp || '',
        message.preserveDrafts === true,
        Number(message.previewRevision) || 0,
        message.navigatePageId
      );
    }
    else if (message.type === 'presets') {
      updatePresets(message.names, message.selected);
      elements.presetName.value = message.selected;
      showToast(message.selected ? '方案已保存' : '方案已删除', false);
    }
    else if (message.type === 'conflict') showConflict(message.message || '源码已发生变化');
    else if (message.type === 'operationError') showToast(message.message || '操作失败', true);
    else if (message.type === 'operationComplete') showToast(message.message || '操作完成', false);
    else if (message.type === 'floatingFallback') showBanner(message.message || '', 'info');
  });

  function bindEvents() {
    elements.showLayout.onclick = () => elements.layoutMode.click();
    for (const value of ['run', 'layout']) {
      elements[value + 'Mode'].onclick = () => {
        if (model?.previewMode === value) return;
        if (collectChanges().length) return showToast('请先应用或撤销坐标草稿，再切换模式', true);
        vscode.postMessage({type: 'previewMode', value});
      };
    }
    elements.layerSection.ontoggle = renderLayers;
    elements.layerSearch.oninput = renderLayers;
    elements.presetList.onchange = () => {
      elements.presetName.value = elements.presetList.value;
      elements.presetLoad.disabled = elements.presetDelete.disabled = !elements.presetList.value;
    };
    for (const type of ['presetSave', 'presetLoad', 'presetDelete']) {
      elements[type].onclick = () => {
        const name = type === 'presetSave' ? elements.presetName.value.trim() : elements.presetList.value;
        if (!name) return elements.presetName.focus();
        vscode.postMessage({type, name});
      };
    }
    elements.reroll.onclick = () => vscode.postMessage({type: 'previewReroll'});
    elements.animationToggle.onclick = () => {
      elements.animationToggle.setAttribute('aria-expanded', String(elements.playback.classList.contains('hidden')));
      refreshPlaybackUI();
    };
    elements.playPrevious.onclick = () => setPlayback('previous');
    elements.playNext.onclick = () => setPlayback('next');
    elements.playToggle.onclick = () => setPlayback('toggle');
    elements.playFrame.oninput = () => setPlayback('frame', Number(elements.playFrame.value));
    elements.playRate.onchange = () => setPlayback('rate', Number(elements.playRate.value));
    elements.playLoop.onchange = () => setPlayback('loop', elements.playLoop.checked);
    elements.zoomOut.addEventListener('click', () => setZoom(zoom - .1));
    elements.zoomIn.addEventListener('click', () => setZoom(zoom + .1));
    elements.zoomReset.addEventListener('click', () => setZoom(1));
    elements.zoomFit.addEventListener('click', fitCanvas);
    elements.zoomOrigin.addEventListener('click', () => {
      const origin = mainDialogContentOrigin(currentScene());
      elements.canvasViewport.scrollLeft = (canvasInsetX + (origin.knownX ? origin.x : 0)) * zoom;
      elements.canvasViewport.scrollTop = (canvasInsetY + (origin.knownY ? origin.y : 0)) * zoom;
    });
    elements.canvasDiagnosticsToggle.addEventListener('click', () => {
      showCanvasDiagnostics = !showCanvasDiagnostics;
      syncCanvasDiagnostics();
    });
    elements.undoButton.addEventListener('click', undo);
    elements.redoButton.addEventListener('click', redo);
    elements.reloadButton.addEventListener('click', () => vscode.postMessage({ type: 'reload' }));
    elements.resetPreview.addEventListener('click', resetPreviewState);
    elements.previewBackButton?.addEventListener('click', () => {
      captureVisibleInputValues();
      vscode.postMessage({ type: 'previewBack', previewRevision: lastPreviewRevision });
    });
    elements.applyButton.addEventListener('click', () => submit('apply'));
    elements.saveButton.addEventListener('click', () => submit('save'));
    elements.saveOffsets.addEventListener('click', () => vscode.postMessage({
      type: 'saveGeeOffsets',
      x: Number(elements.offsetX.value),
      y: Number(elements.offsetY.value),
    }));
    elements.elementX.addEventListener('change', updateFromInspector);
    elements.elementY.addEventListener('change', updateFromInspector);
    elements.elementLocalPreviewValue.addEventListener('input', updateLocalTextPreviewFromInspector);
    elements.locateButton.addEventListener('click', () => {
      if (selectedElementId) vscode.postMessage({ type: 'locate', elementId: selectedElementId });
    });
    elements.patchButton.addEventListener('click', () => vscode.postMessage({ type: 'openPatchManager' }));
    elements.canvasViewport.addEventListener('mousemove', updateCoordinateReadout);
    elements.canvasViewport.addEventListener('mouseleave', () => {
      elements.coordinateReadout.textContent = '坐标 --, --';
      hideDialogTooltip();
    });
    elements.canvasViewport.addEventListener('keydown', onCanvasKeyDown);
    for (const type of ['mousedown', 'click', 'dblclick']) {
      elements.dialogCanvas.addEventListener(type, cycleCanvasSelection, true);
    }
    window.addEventListener('mousemove', onDragMove);
    window.addEventListener('mouseup', finishDrag);
  }

  function updatePresets(names, selected = elements.presetList.value) {
    const list = elements.presetList;
    list.replaceChildren(new Option('选择方案', ''));
    for (const name of names) list.add(new Option(name, name));
    list.value = names.includes(selected) ? selected : '';
    elements.presetLoad.disabled = elements.presetDelete.disabled = !list.value;
  }

  function loadModel(nextModel, geeOffsetHelp, preserveDrafts, previewRevision, navigatePageId) {
    closeLocalInputDialog();
    if (previewRevision < lastPreviewRevision) return;
    lastPreviewRevision = previewRevision;
    const modelIdentityChanged = Boolean(model && (
      model.uri !== nextModel?.uri
      || model.engine !== nextModel?.engine
      || model.functionLabel !== nextModel?.functionLabel
    ));
    const previousControlSnapshots = new Map((model?.scenes || []).flatMap(scene => (scene.elements || []).map(e => [e.id, JSON.stringify(e.localControlState)])));
    if (modelIdentityChanged || model?.documentVersion !== nextModel.documentVersion) {
      hiddenLayers.clear();
      lockedLayers.clear();
    }
    const modeChanged = model?.previewMode !== nextModel.previewMode;
    if (modeChanged) selectedElementId = '';
    model = nextModel;
    document.body.classList.toggle('run-mode', isRunMode());
    document.body.classList.toggle('layout-mode', model.previewMode === 'layout');
    elements.runMode.setAttribute('aria-pressed', String(isRunMode()));
    elements.layoutMode.setAttribute('aria-pressed', String(!isRunMode()));
    elements.reroll.classList.toggle('hidden', !model.hasRandomSamples);
    componentState = null;
    rebuildTemplateDraftGroups();
    if (elements.previewBackButton) elements.previewBackButton.disabled = !model.previewNavigation?.calls?.length;
    if (modelIdentityChanged || modeChanged) currentPageId = '';
    if (navigatePageId && model.pages.some(page => page.id === navigatePageId)) {
      currentPageId = navigatePageId;
      selectedElementId = '';
    }
    conflict = false;
    const validElements = new Set((model.scenes || []).flatMap(scene => [
      ...(scene.elements || []).map(element => element.id),
      ...coordinateBindingElements(scene).map(element => element.id),
    ]));
    const validDraftKeys = new Set([...validElements].map(draftKeyFor));
    if (!preserveDrafts) {
      drafts = new Map();
      history = [];
      historyIndex = 0;
      selectedElementId = '';
      lastDirtyState = false;
      expandedMenuIds = new Set();
      menuSelections = new Map();
      listScrollOffsets = new Map();
      listHorizontalOffsets = new Map();
      toggleStates = new Map();
      sliderStates = new Map();
      inputStates = new Map();
      localTextPreviewValues = new Map();
      runtimeActionStates = new Map();
      countdownStates = new Map();
      animationStates = new Map();
      resetPlaybackClock();
      itemLightStates = new Map();
    } else {
      drafts = new Map([...drafts].filter(([id]) => validDraftKeys.has(id)));
      history = history.filter(entry => validDraftKeys.has(entry.id));
      historyIndex = Math.min(historyIndex, history.length);
      expandedMenuIds = new Set([...expandedMenuIds].filter(id => validElements.has(id)));
      menuSelections = filterRuntimeMap(menuSelections, validElements);
      listHorizontalOffsets = filterRuntimeMap(listHorizontalOffsets, validElements);
      listScrollOffsets = new Map(
        [...listScrollOffsets].filter(([id]) => validElements.has(id))
      );
      toggleStates = filterRuntimeMap(toggleStates, validElements);
      sliderStates = filterRuntimeMap(sliderStates, validElements);
      inputStates = filterRuntimeMap(inputStates, validElements);
      localTextPreviewValues = modelIdentityChanged
        ? new Map()
        : new Map([...localTextPreviewValues].filter(([id]) => {
          const element = findElementInModel(model, id);
          return elementSupportsLocalTextPreview(element);
        }));
      runtimeActionStates = filterRuntimeMap(runtimeActionStates, validElements);
      countdownStates = filterRuntimeMap(countdownStates, validElements);
      animationStates = filterRuntimeMap(animationStates, validElements);
      if (!validElements.has(selectedElementId)) selectedElementId = '';
    }
    previewConditions = new Map();
    for (const group of model.conditionGroups || []) {
      previewConditions.set(group.id, group.satisfied === true);
    }
    for (const scene of model.scenes || []) {
      for (const element of scene.elements || []) {
        if (previousControlSnapshots.get(element.id) !== JSON.stringify(element.localControlState)) {
          toggleStates.delete(element.id); sliderStates.delete(element.id);
        }
        if (element.containerPreview?.variant !== 'list' || listScrollOffsets.has(element.id)) continue;
        listScrollOffsets.set(element.id, Number(element.containerPreview.scrollOffset) || 0);
      }
    }
    for (const scene of model.scenes || []) {
      for (const element of scene.elements || []) initializeControlRuntime(element);
    }
    const availablePages = visiblePages();
    if (isRunMode() && navigatePageId && model.previewNavigation?.activeLabel) {
      currentPageId = preferredPage()?.id || '';
    } else if (!availablePages.some(page => page.id === currentPageId)) currentPageId = preferredPage()?.id || '';
    elements.functionTitle.textContent = model.functionLabel || 'NPC 界面';
    elements.fileTitle.textContent = model.fileName || '';
    elements.fileTitle.title = model.filePath || '';
    elements.engineBadge.textContent = model.engineLabel || model.engine || '--';
    lastDirtyState = collectChanges().length > 0;
    renderOffsets(geeOffsetHelp);
    renderAll();
    // Model warnings are non-blocking diagnostics. They remain available in
    // Details instead of taking a permanent row above the editing canvas.
    hideBanner();
  }

  function filterRuntimeMap(runtime, validElements) {
    return new Map([...runtime].filter(([id]) => validElements.has(id)));
  }

  function findElementInModel(sourceModel, id) {
    for (const scene of sourceModel?.scenes || []) {
      const element = (scene.elements || []).find(candidate => candidate.id === id);
      if (element) return element;
    }
    return null;
  }

  function elementSupportsLocalTextPreview(element) {
    const preview = element?.textPreview;
    if (element?.kind !== 'text' || preview?.textValueStatus !== 'runtime-placeholder') {
      return false;
    }
    const visibleText = (preview.lines || [])
      .flatMap(line => (line || []).map(run => String(run?.text || '')))
      .join('');
    return visibleText === '预览文字';
  }

  function localTextPreviewValue(element) {
    if (!elementSupportsLocalTextPreview(element)
      || !localTextPreviewValues.has(element.id)) return null;
    return localTextPreviewValues.get(element.id);
  }

  function initializeControlRuntime(element) {
    if (element.menuPreview && !menuSelections.has(element.id)) {
      menuSelections.set(
        element.id,
        element.menuPreview.selected || element.menuPreview.items?.[0] || '请选择'
      );
    }
    if (element.togglePreview && !toggleStates.has(element.id)) {
      const initial = element.localControlState ? element.localControlState.value === 1 : element.togglePreview.initialChecked ?? element.togglePreview.checked;
      if (typeof initial === 'boolean') toggleStates.set(element.id, initial);
    }
    if (element.sliderPreview && !sliderStates.has(element.id)) {
      const dynamic = element.sliderPreview.dynamicFields?.some(field => !element.localControlState || !['maximum','value'].includes(field));
      const invalid = element.sliderPreview.invalidFields?.length > 0;
      const initial = element.localControlState?.value ?? element.sliderPreview.initialValue;
      if (!dynamic && !invalid && Number.isFinite(Number(initial))) {
        sliderStates.set(element.id, Number(initial));
      }
    }
    if (element.inputPreview && !inputStates.has(element.id)) {
      inputStates.set(element.id, { value: '', touched: false, error: '' });
    }
    if (element.countdownPreview && !countdownStates.has(element.id)) {
      const preview = element.countdownPreview;
      const blockedDynamic = preview.dynamicFields?.some(field => (
        field === 'seconds' || field === 'repeat' || field === 'format'
      ));
      const blockedInvalid = Boolean(preview.invalidFields?.length);
      if (!blockedDynamic && !blockedInvalid && Number.isFinite(Number(preview.seconds))) {
        countdownStates.set(element.id, {
          startedAt: Date.now(),
          initialSeconds: Math.max(0, Math.floor(Number(preview.seconds))),
          repeatCount: preview.repeatCount,
        });
      }
    }
    if (element.animationPreview) {
      const preview = element.animationPreview;
      const signature = [
        preview.variant,
        element.assetRef?.willIndex,
        element.assetRef?.imageIndex,
        preview.frameCount,
        preview.previewIntervalMs,
        preview.repeatCount,
        preview.finishHide,
        preview.finishPolicyConflict,
      ].join('|');
      const current = animationStates.get(element.id);
      if (!current || current.signature !== signature) {
        animationStates.set(element.id, {
          signature,
          elapsed: 0,
          frameIndex: 0,
          completedLoops: 0,
          status: preview.staticFirstFrameOnly ? 'static-first-frame' : 'ready',
        });
      }
    }
  }

  function renderOffsets(geeOffsetHelp) {
    const offsets = model?.offsets;
    if (!offsets) {
      elements.offsetBar.classList.add('hidden');
      elements.offsetBar.classList.remove('read-only-offsets');
      document.body.classList.remove('has-offsets');
      return;
    }
    elements.offsetBar.classList.remove('hidden');
    elements.offsetX.value = String(offsets.memoX || 0);
    elements.offsetY.value = String(offsets.memoY || 0);
    const labels = { setup: '!Setup.txt', workspace: '工作区', default: '默认 0,0' };
    elements.offsetSource.textContent = labels[offsets.source] || '';
    const editable = model.engine === 'GEE';
    elements.offsetBar.classList.toggle('read-only-offsets', !editable);
    elements.offsetX.disabled = !editable;
    elements.offsetY.disabled = !editable;
    elements.saveOffsets.classList.toggle('hidden', !editable);
    elements.offsetHelp.textContent = editable ? geeOffsetHelp : (offsets.setupPath || '');
    elements.offsetHelp.title = elements.offsetHelp.textContent;
    syncOffsetLayout();
  }

  function renderAll() {
    renderSceneList();
    renderActUiPreviews();
    renderScene();
    renderInspector();
    renderChangeList();
    updateButtons();
    syncCanvasDiagnostics();
  }

  function syncCanvasDiagnostics() {
    document.body.classList.toggle('show-diagnostics', showCanvasDiagnostics);
    syncOffsetLayout();
    elements.dialogCanvas.classList.toggle('show-canvas-diagnostics', showCanvasDiagnostics);
    elements.actUiPreviewPanel.classList.toggle('show-act-ui-diagnostics', showCanvasDiagnostics);
    elements.canvasDiagnosticsToggle.setAttribute('aria-pressed', String(showCanvasDiagnostics));
    elements.canvasDiagnosticsToggle.textContent = showCanvasDiagnostics ? '收起' : '详情';
    elements.canvasDiagnosticsToggle.title = showCanvasDiagnostics ? '隐藏详细信息' : '显示详细信息';
    if (showCanvasDiagnostics) {
      elements.elementLocalPreviewValue.setAttribute('aria-describedby', 'elementLocalPreviewState');
    } else {
      elements.elementLocalPreviewValue.removeAttribute('aria-describedby');
    }
    const scene = currentScene();
    const conditionText = formatPageConditions(scene);
    elements.conditionText.textContent = conditionText;
    elements.conditionSection.classList.toggle('hidden', !conditionText);
    syncInspectorVisibility(selectedElement());
  }

  function syncOffsetLayout() {
    const hasOffsets = Boolean(model?.offsets);
    const editable = model?.engine === 'GEE';
    document.body.classList.toggle('has-offsets', hasOffsets && (editable || showCanvasDiagnostics));
  }

  function renderActUiPreviews() {
    const currentLabel = String(currentScene()?.sourceLabel || model?.functionLabel || '').toUpperCase();
    const previews = (Array.isArray(model?.actUiPreviews) ? model.actUiPreviews : [])
      .filter(preview => preview?.activeInPreview === true || !preview?.sourceLabel
        || String(preview.sourceLabel).toUpperCase() === currentLabel);
    elements.actUiPreviewList.textContent = '';
    elements.actUiPreviewCount.textContent = String(previews.length);
    elements.actUiPreviewPanel.classList.toggle('hidden', previews.length === 0);
    for (const [index, preview] of previews.entries()) {
      elements.actUiPreviewList.appendChild(createActUiPreviewCard(preview, index));
    }
  }

  function createActUiPreviewCard(preview, index) {
    const fields = Array.isArray(preview?.fields) ? preview.fields : [];
    const card = document.createElement('article');
    card.className = 'act-ui-preview-card';
    card.dataset.actUiCardId = String(preview?.id || `ACT_UI_${index + 1}`);
    card.dataset.actUiCommand = String(preview?.command || 'unknown');
    card.dataset.actUiSimulation = 'partial';
    card.dataset.actUiLocalOnly = 'true';

    const dynamicFields = actUiDiagnosticFields(preview?.dynamicFields, fields, 'dynamic');
    const invalidFields = actUiDiagnosticFields(preview?.invalidFields, fields, 'invalid');
    if (dynamicFields.length > 0) card.dataset.actUiDynamicFields = dynamicFields.join(',');
    if (invalidFields.length > 0) card.dataset.actUiInvalidFields = invalidFields.join(',');
    if (preview?.evidenceStatus === 'evidence-blocked') {
      card.dataset.actUiEvidenceStatus = 'evidence-blocked';
      card.classList.add('act-ui-preview-evidence-blocked');
    }
    if (preview?.sourceLabel) card.dataset.actUiSourceLabel = String(preview.sourceLabel);
    if (Number.isInteger(preview?.lineNumber)) card.dataset.actUiLineNumber = String(preview.lineNumber);

    const heading = document.createElement('div');
    heading.className = 'act-ui-preview-card-heading';
    const title = document.createElement('strong');
    title.textContent = actUiCommandLabel(preview?.command);
    const command = document.createElement('code');
    command.textContent = String(preview?.command || 'unknown');
    heading.append(title, command);

    const fieldList = document.createElement('div');
    fieldList.className = 'act-ui-field-list';
    if (fields.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'act-ui-field act-ui-field-invalid';
      empty.dataset.actUiField = '<missing-fields>';
      empty.dataset.actUiFieldStatus = 'invalid';
      empty.textContent = '字段模型缺失，未进行静态推断';
      fieldList.appendChild(empty);
    } else {
      for (const field of fields) fieldList.appendChild(createActUiField(field));
    }

    if (preview?.warning) {
      const warning = document.createElement('div');
      warning.className = 'act-ui-preview-warning';
      warning.textContent = String(preview.warning);
      card.append(heading, fieldList, warning);
    } else {
      card.append(heading, fieldList);
    }

    const boundary = document.createElement('div');
    boundary.className = 'act-ui-preview-boundary';
    boundary.dataset.actUiBoundary = 'display-only';
    boundary.textContent = 'Partial simulation：仅本地展示；不执行服务器标签、客户端窗口、宿主动作或导航。';
    card.appendChild(boundary);
    return card;
  }

  function createActUiField(field) {
    const status = actUiFieldStatus(field?.status);
    const row = document.createElement('div');
    row.className = `act-ui-field act-ui-field-${status}`;
    row.dataset.actUiField = String(field?.name || '<unnamed>');
    row.dataset.actUiFieldStatus = status;

    const name = document.createElement('span');
    name.className = 'act-ui-field-name';
    name.textContent = String(field?.name || '<unnamed>');
    const value = document.createElement('span');
    value.className = 'act-ui-field-value';
    const displayValue = actUiFieldValue(field, status);
    value.textContent = displayValue;
    if (field?.displayValueSource) {
      row.dataset.actUiDisplayKind = String(field.displayValueSource.kind || 'text');
      row.dataset.actUiDisplayStatus = String(field.displayValueSource.status || 'runtime-placeholder');
    }
    if (/-label$/u.test(String(field?.name || '')) && /^@/u.test(displayValue)) {
      value.classList.add('act-ui-action-label');
      value.dataset.actUiActionBoundary = 'display-only';
    }
    const badge = document.createElement('small');
    badge.className = 'act-ui-field-status';
    badge.textContent = actUiFieldStatusLabel(status);
    row.append(name, value, badge);
    return row;
  }

  function actUiDiagnosticFields(explicitFields, fields, status) {
    const values = Array.isArray(explicitFields)
      ? explicitFields.map(value => String(value)).filter(Boolean)
      : [];
    for (const field of fields) {
      if (field?.status !== status || !field?.name) continue;
      const name = String(field.name);
      if (!values.includes(name)) values.push(name);
    }
    return values;
  }

  function actUiFieldStatus(value) {
    return ['static', 'dynamic', 'invalid', 'evidence-blocked'].includes(value)
      ? value
      : 'invalid';
  }

  function actUiFieldValue(field, status) {
    if (field?.displayValueSource?.value !== undefined) {
      return formatActUiValue(field.displayValueSource.value);
    }
    if (field && field.value !== undefined) return formatActUiValue(field.value);
    if (status === 'dynamic') return '未确定';
    if (status === 'evidence-blocked') return '证据不足，未应用';
    if (status === 'invalid') return '非法或缺失';
    return '（空）';
  }

  function formatActUiValue(value) {
    if (Array.isArray(value)) return `[${value.map(item => String(item)).join(', ')}]`;
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    if (value === null) return 'null';
    return String(value);
  }

  function actUiFieldStatusLabel(status) {
    return {
      static: '静态',
      dynamic: '动态未知',
      invalid: '非法/缺失',
      'evidence-blocked': '证据阻断',
    }[status];
  }

  function actUiCommandLabel(command) {
    return {
      messagebox: '消息框',
      'show-progress-bar': '进度窗口',
      'play-window-effect': '窗口特效',
      'send-move-hint': '移动提示',
      'open-upgrade-dialog': '装备升级窗口',
      'open-client-dialog': '客户端窗口',
      'add-client-control': '创建客户端组件',
      'set-npc-options': 'NPC 交互选项',
      'update-npc-components': '更新 NPC 组件',
    }[command] || '未知 #ACT 界面动作';
  }

  function syncLayerSelection() {
    for (const row of elements.layerList.children) {
      row.classList.toggle('is-selected', row.dataset.layerId === selectedElementId);
    }
  }

  function renderLayers() {
    const items = (currentScene()?.elements || []).filter(item =>
      !['gom-full', 'gom-oninit', 'gom-onclick'].includes(item.statementId));
    elements.layerSection.classList.toggle('hidden', isRunMode() || !items.length);
    elements.layerCount.textContent = String(items.length);
    if (!elements.layerSection.open || isRunMode()) return;
    const query = elements.layerSearch.value.toLowerCase().trim();
    const nodes = document.createDocumentFragment();
    for (const item of items.reverse()) {
      const {id} = item;
      const caption = [item.lineNumber, item.text || item.itemPreview?.label || item.token].filter(Boolean).join(' · ');
      if (query && ![caption, item.raw, item.token].join(' ').toLowerCase().includes(query)) continue;
      const row = document.createElement('div');
      row.dataset.layerId = id;
      const button = (text, title, listener) => {
        const node = document.createElement('button');
        node.title = title;
        node.textContent = text;
        node.onclick = listener;
        row.append(node);
        return node;
      };
      button(caption, item.raw, () => {
        selectElement(id, false);
        canvasNode(id)?.scrollIntoView({block: 'center', inline: 'center'});
      });
      for (const [state, off, on, tooltip] of [[hiddenLayers, '隐', '显', '隐藏或显示'], [lockedLayers, '锁', '解', '锁定或解锁']]) {
        const btn = button(state.has(id) ? on : off, tooltip, () => {
          if (!state.delete(id)) state.add(id);
          btn.textContent = state.has(id) ? on : off;
          btn.setAttribute('aria-pressed', String(state.has(id)));
          if (state === hiddenLayers) refreshComponentVisibility();
          else canvasNode(id)?.classList.toggle('locked', !item.editable || state.has(id));
          if (selectedElementId === id) renderInspector();
        });
        btn.setAttribute('aria-pressed', String(state.has(id)));
      }
      nodes.append(row);
    }
    elements.layerList.replaceChildren(nodes);
    syncLayerSelection();
  }

  function visiblePages() {
    const pages = model?.pages || [];
    if (!isRunMode()) return pages;
    const target = model.previewNavigation?.activeLabel?.toUpperCase();
    const rendered = pages.filter(page => page.elements?.length || page.background || page.addDlgWindow
      || (target && page.sourceLabel.toUpperCase() === target));
    if (rendered.length) return rendered;
    const active = (model.previewNavigation?.activeLabel || model.functionLabel || '').toUpperCase();
    return pages.filter(page => page.sourceLabel.toUpperCase() === active);
  }

  function renderSceneList() {
    elements.sceneList.textContent = '';
    const pages = visiblePages();
    elements.sceneCount.textContent = String(pages.length);
    for (const page of pages) elements.sceneList.appendChild(createPageButton(page));
    renderPreviewInputs();
    elements.presetSection.classList.toggle('hidden', !model.previewInputs?.length && !model.hasRandomSamples && elements.presetList.length <= 1);
  }

  function renderPreviewInputs() {
    const list = elements.previewInputList;
    if (!list) return;
    const items = [];
    const uniqueNames = new Set();
    for (const item of model?.previewInputs || []) {
      if (uniqueNames.has(item.name)) continue;
      uniqueNames.add(item.name);
      items.push(item);
    }
    elements.previewInputSection.classList.toggle('hidden', items.length === 0);
    elements.previewInputSearch.hidden = items.length <= 6;
    if (elements.previewInputSearch.hidden) elements.previewInputSearch.value = '';
    const query = elements.previewInputSearch.hidden
      ? ''
      : (elements.previewInputSearch.value || '').toLowerCase();
    const rows = new Map([...list.children].map(row => [row.dataset.name, row]));
    const names = new Set();
    for (const item of items) {
      // A variable is one control even when referenced by several conditions.
      names.add(item.name);
      let row = rows.get(item.name);
      if (!row || row.dataset.kind !== item.kind || row.dataset.scenario !== (item.scenario || '')) {
        if (row) row.remove();
        row = createPreviewInputRow(item);
        row.dataset.scenario = item.scenario || '';
        list.appendChild(row);
      }
      row.hidden = !`${item.name} ${item.description || ''}`.toLowerCase().includes(query);
      if (item.scenario === 'equipment-layout') {
        const editor = row.querySelector('.preview-equipment-layout');
        if (editor.dataset.previewDraft !== 'true') updatePreviewEquipmentLayout(editor, item.value);
        row.querySelector('.preview-input-type').textContent = item.value === undefined ? '简化场景' : '按槽位';
        row.querySelector('.preview-input-reset').classList.toggle('active', item.value === undefined);
        if (!row.querySelector('[aria-invalid="true"]')) {
          row.classList.remove('has-error', 'is-pending');
          row.querySelector('.preview-input-state').textContent = '';
        }
        continue;
      }
      if (item.scenario === 'equipment') {
        const name = item.equipmentName || item.name.slice(5, -1), actor = item.equipmentActor === 'hero' ? '英雄' : '';
        row.querySelector('.preview-input-heading > span').textContent = actor ? `${actor} · ${name}` : name;
        row.querySelector('input').setAttribute('aria-label', `${actor}穿戴 ${name}`);
      }
      row.querySelector('.preview-input-type').textContent = {
        flag: '开关', number: '数字', text: '文字', list: '列表', dictionary: '字典',
      }[item.kind] || '文字';
      if (item.scenario) row.querySelector('.preview-input-type').textContent = {
        job: '职业', namelist: '名单', title: '称号', hero: '英雄', count: '模拟数量',
        equipment: item.equipmentSlot?.label || (item.kind === 'number' ? '穿戴数量' : '穿戴'),
      }[item.scenario] || '开关';
      const description = row.querySelector('.preview-input-description');
      description.textContent = [item.description,
        item.typeUncertain ? '引擎资料未确定类型，暂按文字输入；不会执行服务器查询。' : '',
      ].filter(Boolean).join(' · ');
      description.hidden = !description.textContent;
      description.classList.toggle('uncertain', !!item.typeUncertain);
      description.title = description.textContent;
      const reset = row.querySelector('.preview-input-reset');
      const automatic = item.value === undefined;
      reset.classList.toggle('active', automatic);
      reset.setAttribute('aria-pressed', String(automatic));
      if (item.kind === 'list' || item.kind === 'dictionary') {
        const editor = row.querySelector('.preview-collection');
        if (editor.dataset.previewDraft !== 'true') updatePreviewCollection(editor, item.value);
      } else {
        const input = row.querySelector('input, select');
        if (input !== document.activeElement || input.dataset.previewDraft !== 'true') {
          input.checked = item.value === '1';
          input.value = item.kind === 'flag' ? '1' : item.scenario === 'job' ? (item.value || '').toLowerCase() : item.value ?? '';
          input.setCustomValidity('');
          input.removeAttribute('aria-invalid');
        }
      }
      if (!row.querySelector('[aria-invalid="true"]')) {
        row.classList.remove('has-error', 'is-pending');
        row.querySelector('.preview-input-state').textContent = item.value === undefined
          ? '自动'
          : item.kind === 'flag' ? (item.scenario === 'title' ? (item.value === '1' ? '拥有' : '未拥有') : (item.value === '1' ? '开' : '关')) : '已输入';
      }
    }
    for (const [name, row] of rows) if (!names.has(name)) row.remove();
    elements.previewInputSearch.oninput = renderPreviewInputs;
  }

  function createPreviewInputRow(item) {
    const row = document.createElement('div');
    row.className = 'preview-input-row';
    row.dataset.name = item.name;
    row.dataset.kind = item.kind;
    const label = document.createElement('label');
    label.className = 'preview-input-heading';
    const title = document.createElement('span');
    title.textContent = item.scenario === 'title' ? item.name.slice(6, -1) : item.scenario === 'equipment' ? (item.equipmentName || item.name.slice(5,-1)) : item.name;
    if (item.scenario === 'hero') title.textContent = '英雄在场';
    if (item.scenario === 'equipment-layout') title.textContent = `${item.equipmentActor === 'hero' ? '英雄' : '玩家'}装备`;
    const type = document.createElement('small');
    type.className = 'preview-input-type';
    label.append(title, type);
    const description = document.createElement('small');
    description.className = 'preview-input-description';
    const state = document.createElement('small');
    state.className = 'preview-input-state';
    state.setAttribute('aria-live', 'polite');
    state.title = '当前预览状态';
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'preview-input-reset';
    reset.textContent = '自动';
    reset.title = '恢复自动';
    reset.setAttribute('aria-label', `${item.name} 恢复自动`);
    const submit = value => {
      for (const field of row.querySelectorAll('input, [data-preview-draft]')) {
        field.dataset.previewDraft = 'false';
        field.removeAttribute('aria-invalid');
        if (typeof field.setCustomValidity === 'function') field.setCustomValidity('');
      }
      row.classList.remove('has-error');
      row.classList.add('is-pending');
      state.textContent = '正在更新…';
      vscode.postMessage({ type: 'previewInput', name: item.name, value });
    };
    const error = (input, message) => {
      input.setCustomValidity(message);
      input.setAttribute('aria-invalid', 'true');
      row.classList.remove('is-pending');
      row.classList.add('has-error');
      state.textContent = message;
    };
    reset.addEventListener('click', () => submit(null));
    row.append(label, reset);
    if (item.scenario === 'equipment-layout') {
      reset.textContent = '简化';
      reset.title = '切回简化场景';
      row.appendChild(createPreviewEquipmentLayout(item, submit, error));
    } else if (item.kind === 'list' || item.kind === 'dictionary') {
      row.appendChild(createPreviewCollection(item, submit, error));
    } else {
      const input = document.createElement(item.scenario === 'job' ? 'select' : 'input');
      input.dataset.previewName = item.name;
      // Native number fields normalize/sanitize values; textual decimals retain
      // large GOM integers exactly and have the same grammar as the provider.
      if (item.scenario === 'job') {
        for (const [value, text] of [['', '自动 / 未指定'], ['warrior', '战士'], ['wizard', '法师'], ['taoist', '道士']]) {
          const option = document.createElement('option'); option.value = value; option.textContent = text; input.appendChild(option);
        }
      } else input.type = item.kind === 'flag' ? 'checkbox' : 'text';
      if (item.kind === 'number') input.inputMode = 'decimal';
      if (['equipment','count'].includes(item.scenario) && item.kind === 'number') input.inputMode = 'numeric';
      input.maxLength = 4096;
      input.setAttribute('aria-label', item.scenario === 'title' ? `拥有称号 ${item.name.slice(6, -1)}` : item.scenario === 'equipment' ? `穿戴 ${item.equipmentName || item.name.slice(5,-1)}` : item.name);
      if (item.scenario === 'hero') input.setAttribute('aria-label', '英雄在场');
      input.placeholder = item.kind === 'text' ? '预览文字' : '0';
      input.className = 'preview-input-value';
      if (item.kind === 'flag') label.appendChild(input);
      else row.appendChild(input);
      input.addEventListener('input', () => {
        input.dataset.previewDraft = 'true';
        input.setCustomValidity('');
        input.removeAttribute('aria-invalid');
        row.classList.remove('has-error');
      });
      input.addEventListener('change', () => {
        const value = item.kind === 'flag' ? (input.checked ? '1' : '0') : input.value;
        if (item.scenario === 'job' && value === '') { submit(null); return; }
        if (item.kind === 'number' && value.trim() === '') { submit(null); return; }
        if (['equipment','count'].includes(item.scenario) && item.kind === 'number' && (!/^\d{1,10}$/.test(value) || Number(value) > 2147483647)) {
          error(input, '请输入 0 至 2147483647 的整数');
          return;
        }
        if (item.kind === 'number' && (!/^[+-]?\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(Number(value)))) {
          error(input, '请输入普通十进制数字（如 -12.5）；不支持 e 指数写法。清空可恢复自动。');
          return;
        }
        if (value.length > 4096 || /[\r\n\x00]/.test(value)) {
          error(input, '预览值最多 4096 字符，不能包含换行或空字符。');
          return;
        }
        submit(value);
      });
      input.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          input.blur();
        }
      });
    }
    row.append(description, state);
    return row;
  }

  function createPreviewEquipmentLayout(item, submit, error) {
    const editor = document.createElement('div');
    editor.className = 'preview-equipment-layout';
    editor.dataset.equipmentName = item.name;
    editor.dataset.previewDraft = 'false';
    editor._equipmentLabels = item.equipmentOrdinaryLabels || [];
    editor._equipmentListId = `preview-equipment-names-${item.equipmentActor === 'hero' ? 'hero' : 'player'}`;
    const suggestions = document.createElement('datalist'); suggestions.id = editor._equipmentListId;
    for (const name of item.equipmentNames || []) {
      const option = document.createElement('option'); option.value = name; suggestions.appendChild(option);
    }
    const enableLabel = document.createElement('label');
    enableLabel.className = 'preview-equipment-enable';
    const enable = document.createElement('input'); enable.type = 'checkbox';
    enable.setAttribute('aria-label', `${item.equipmentActor === 'hero' ? '英雄' : '玩家'}启用装备布局`);
    enableLabel.append(enable, document.createTextNode('按容器 / 槽位设置'));
    const body = document.createElement('div'); body.className = 'preview-equipment-body';
    const entries = document.createElement('div'); entries.className = 'preview-equipment-entries';
    const add = document.createElement('button'); add.type = 'button'; add.textContent = '+ 装备';
    add.className = 'preview-equipment-add';
    const apply = () => {
      const items = [], occupied = new Set();
      for (const row of entries.children) {
        const name = row.querySelector('[data-equipment-item]');
        const container = row.querySelector('[data-equipment-container]').value;
        const slot = Number(row.querySelector('[data-equipment-slot]').value);
        if (!name.value.trim() || name.value.length > 512 || /[\r\n\x00]/.test(name.value)) { error(name, '请输入装备名称（最多 512 字）'); return; }
        const identity = `${container}:${slot}`;
        if (occupied.has(identity)) { error(name, '该槽位已有装备'); return; }
        occupied.add(identity); items.push({ name: name.value, container, slot });
      }
      submit(JSON.stringify({ version: 1, items }));
    };
    editor._equipmentApply = apply;
    editor._equipmentSubmit = submit;
    enable.addEventListener('change', () => submit(enable.checked ? JSON.stringify({ version: 1, items: [] }) : null));
    add.addEventListener('click', () => {
      if (entries.children.length >= 48) return;
      const used = new Set([...entries.children].map(row => `${row.querySelector('[data-equipment-container]').value}:${row.querySelector('[data-equipment-slot]').value}`));
      let target;
      for (const [container, count] of [['ordinary', 30], ['jewelry', 6], ['godbless', 12]]) {
        for (let slot = 0; slot < count; slot++) if (!used.has(`${container}:${slot}`)) { target = { container, slot, name: '' }; break; }
        if (target) break;
      }
      if (!target) return;
      editor.dataset.previewDraft = 'true';
      const row = createPreviewEquipmentEntry(editor, target);
      entries.appendChild(row); row.querySelector('[data-equipment-item]').focus();
    });
    body.append(entries, add); editor.append(enableLabel, body, suggestions);
    return editor;
  }

  function createPreviewEquipmentEntry(editor, item) {
    const row = document.createElement('div'); row.className = 'preview-equipment-entry';
    const container = document.createElement('select'); container.dataset.equipmentContainer = '';
    container.setAttribute('aria-label', '装备容器');
    for (const [value, text] of [['ordinary', '普通'], ['jewelry', '首饰盒'], ['godbless', '神佑']]) {
      const option = document.createElement('option'); option.value = value; option.textContent = text; container.appendChild(option);
    }
    container.value = item.container;
    const slot = document.createElement('select'); slot.dataset.equipmentSlot = ''; slot.setAttribute('aria-label', '装备槽位');
    const populateSlots = value => {
      slot.textContent = '';
      const count = { ordinary: 30, jewelry: 6, godbless: 12 }[container.value];
      for (let index = 0; index < count; index++) {
        const option = document.createElement('option'); option.value = String(index);
        option.textContent = container.value === 'ordinary' ? `${index} ${editor._equipmentLabels[index] || '槽位'}` : `槽位 ${index}`;
        slot.appendChild(option);
      }
      slot.value = String(value < count ? value : 0);
    };
    populateSlots(item.slot);
    const name = document.createElement('input'); name.dataset.equipmentItem = ''; name.maxLength = 512;
    name.setAttribute('list', editor._equipmentListId);
    name.value = item.name; name.placeholder = '装备名称'; name.setAttribute('aria-label', '装备名称');
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '−'; remove.setAttribute('aria-label', '移除装备');
    remove.addEventListener('click', () => { row.remove(); editor.dataset.previewDraft = 'true'; editor._equipmentApply(); });
    for (const field of [container, slot, name]) {
      field.addEventListener('input', () => { editor.dataset.previewDraft = 'true'; field.dataset.previewDraft = 'true'; field.removeAttribute('aria-invalid'); field.setCustomValidity(''); });
      field.addEventListener('change', () => { if (field === container) populateSlots(Number(slot.value)); editor._equipmentApply(); });
    }
    row.append(container, slot, name, remove);
    return row;
  }

  function updatePreviewEquipmentLayout(editor, value) {
    let state;
    try { state = value === undefined ? undefined : JSON.parse(value); } catch { state = undefined; }
    const enabled = !!state?.items;
    editor.querySelector('.preview-equipment-enable input').checked = enabled;
    editor.querySelector('.preview-equipment-body').hidden = !enabled;
    // Keep focused controls and their selection when an unrelated field rerenders.
    if (editor._equipmentEncoded === value) return;
    editor._equipmentEncoded = value;
    const entries = editor.querySelector('.preview-equipment-entries');
    const items = state?.items || [];
    while (entries.children.length > items.length) entries.lastElementChild.remove();
    items.forEach((item, index) => {
      let row = entries.children[index];
      if (!row || row.querySelector('[data-equipment-container]').value !== item.container) {
        const replacement = createPreviewEquipmentEntry(editor, item);
        if (row) row.replaceWith(replacement); else entries.appendChild(replacement);
        row = replacement;
      }
      row.querySelector('[data-equipment-slot]').value = String(item.slot);
      row.querySelector('[data-equipment-item]').value = item.name;
    });
    editor.querySelector('.preview-equipment-add').disabled = entries.children.length >= 48;
  }

  function createPreviewCollection(item, submit, error) {
    const editor = document.createElement('div');
    editor.className = 'preview-collection';
    editor.dataset.previewName = item.name;
    editor.dataset.kind = item.kind;
    const help = document.createElement('small');
    help.className = 'preview-collection-help';
    help.textContent = item.kind === 'list'
      ? '下标从 0 开始；空项会保留。'
      : '键名区分大小写，不能重复。';
    const entries = document.createElement('div');
    entries.className = 'preview-collection-entries';
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'preview-collection-add';
    add.textContent = item.kind === 'list' ? '+ 添加一项' : '+ 添加键值';
    add.setAttribute('aria-label', `${item.name} ${add.textContent.slice(2)}`);
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'preview-collection-clear';
    clear.textContent = '清空';
    clear.title = '显式使用空集合；与恢复自动不同';
    clear.setAttribute('aria-label', `${item.name} 使用空${item.kind === 'list' ? '列表' : '字典'}`);
    clear.addEventListener('click', () => {
      entries.textContent = '';
      editor.dataset.previewDraft = 'false';
      updatePreviewCollectionIndices(editor);
      submit(item.kind === 'list' ? '[]' : '{}');
    });
    const apply = () => {
      const values = item.kind === 'list' ? [] : Object.create(null);
      const keys = new Set();
      for (const entry of entries.children) {
        const value = entry.querySelector('[data-collection-value]');
        const key = entry.querySelector('[data-collection-key]');
        if (key && (!key.value || key.value.length > 4096 || keys.has(key.value) || /[\r\n\x00]/.test(key.value))) {
          error(key, !key.value ? '请填写字典键名后应用。' : keys.has(key.value) ? '字典键名重复，请修改。' : '键名最多 4096 字符，不能包含换行或空字符。');
          return;
        }
        if (value.value.length > 4096 || /[\r\n\x00]/.test(value.value)) {
          error(value, '每项最多 4096 字符，不能包含换行或空字符。');
          return;
        }
        if (key) { keys.add(key.value); values[key.value] = value.value; }
        else values.push(value.value);
      }
      const encoded = JSON.stringify(values);
      if (encoded.length > 65536) {
        const last = entries.lastElementChild?.querySelector('input');
        if (last) error(last, '列表或字典的预览数据过长，请减少条目。');
        return;
      }
      submit(encoded);
    };
    editor._previewApply = apply;
    add.addEventListener('click', () => {
      if (entries.children.length >= 512) return;
      editor.dataset.previewDraft = 'true';
      const entry = createPreviewCollectionEntry(editor, '', '');
      entries.appendChild(entry);
      updatePreviewCollectionIndices(editor);
      entry.querySelector('input').focus();
      if (item.kind === 'list') apply();
    });
    const actions = document.createElement('div');
    actions.className = 'preview-collection-actions';
    actions.append(add, clear);
    editor.append(help, entries, actions);
    return editor;
  }

  function createPreviewCollectionEntry(editor, key, value) {
    const entry = document.createElement('div');
    entry.className = `preview-collection-entry ${editor.dataset.kind}`;
    if (editor.dataset.kind === 'dictionary') {
      const field = document.createElement('input');
      field.dataset.collectionKey = '';
      field.placeholder = '键名';
      field.value = key;
      field.maxLength = 4096;
      entry.appendChild(field);
    } else {
      const index = document.createElement('span');
      index.className = 'preview-collection-index';
      entry.appendChild(index);
    }
    const field = document.createElement('input');
    field.dataset.collectionValue = '';
    field.placeholder = '值（可为空）';
    field.value = value;
    field.maxLength = 4096;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'preview-collection-remove';
    remove.textContent = '−';
    remove.addEventListener('click', () => {
      entry.remove();
      editor.dataset.previewDraft = 'true';
      updatePreviewCollectionIndices(editor);
      editor._previewApply();
    });
    entry.append(field, remove);
    for (const input of entry.querySelectorAll('input')) {
      input.addEventListener('input', () => {
        editor.dataset.previewDraft = 'true';
        input.dataset.previewDraft = 'true';
        input.setCustomValidity('');
        input.removeAttribute('aria-invalid');
        input.closest('.preview-input-row')?.classList.remove('has-error');
      });
      input.addEventListener('change', () => editor._previewApply());
      input.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          input.blur();
        }
      });
    }
    return entry;
  }

  function updatePreviewCollectionIndices(editor) {
    const entries = editor.querySelector('.preview-collection-entries');
    [...entries.children].forEach((entry, index) => {
      const position = entry.querySelector('.preview-collection-index');
      if (position) position.textContent = `[${index}]`;
      entry.querySelector('[data-collection-key]')?.setAttribute('aria-label', `${editor.dataset.previewName} 第 ${index + 1} 项键名`);
      entry.querySelector('[data-collection-value]').setAttribute('aria-label', `${editor.dataset.previewName} 第 ${index + 1} 项值`);
      entry.querySelector('button').setAttribute('aria-label', `${editor.dataset.previewName} 删除第 ${index + 1} 项`);
    });
    editor.querySelector('.preview-collection-add').disabled = entries.children.length >= 512;
  }

  function updatePreviewCollection(editor, encoded) {
    let value;
    try { value = JSON.parse(encoded || (editor.dataset.kind === 'list' ? '[]' : '{}')); }
    catch { value = editor.dataset.kind === 'list' ? [] : {}; }
    const pairs = editor.dataset.kind === 'list'
      ? (Array.isArray(value) ? value.map((entry, index) => [String(index), entry]) : [])
      : (value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : []);
    const entries = editor.querySelector('.preview-collection-entries');
    for (let index = 0; index < pairs.length; index++) {
      let entry = entries.children[index];
      if (!entry) {
        entry = createPreviewCollectionEntry(editor, pairs[index][0], String(pairs[index][1]));
        entries.appendChild(entry);
      }
      const key = entry.querySelector('[data-collection-key]');
      if (key) key.value = pairs[index][0];
      entry.querySelector('[data-collection-value]').value = String(pairs[index][1]);
    }
    while (entries.children.length > pairs.length) entries.lastElementChild.remove();
    updatePreviewCollectionIndices(editor);
  }

  function createPageButton(page) {
    const button = document.createElement('button');
    button.type = 'button';
    const active = page.id === currentPageId;
    button.className = `scene-button${active ? ' active' : ''}`;
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
    const title = document.createElement('strong');
    title.textContent = page.sourceLabel;
    const summary = document.createElement('span');
    summary.textContent = page.executionPreview ? '只读' : '';
    button.appendChild(title);
    if (summary.textContent) button.appendChild(summary);
    button.addEventListener('click', () => {
      currentPageId = page.id;
      selectedElementId = '';
      renderAll();
    });
    return button;
  }


  function resetPreviewState() {
    hiddenLayers.clear();
    lockedLayers.clear();
    componentState = null;
    for (const input of elements.previewInputList?.querySelectorAll('input, [data-preview-draft]') || []) {
      input.dataset.previewDraft = 'false';
      input.removeAttribute('aria-invalid');
      if (typeof input.setCustomValidity === 'function') input.setCustomValidity('');
    }
    previewConditions = new Map((model?.conditionGroups || []).map(group => [group.id, false]));
    selectedElementId = '';
    expandedMenuIds = new Set();
    menuSelections = new Map();
    listScrollOffsets = new Map();
    listHorizontalOffsets = new Map();
    toggleStates = new Map();
    sliderStates = new Map();
    inputStates = new Map();
    localTextPreviewValues = new Map();
    runtimeActionStates = new Map();
    countdownStates = new Map();
    animationStates = new Map();
    resetPlaybackClock();
    itemLightStates = new Map();
    for (const scene of model?.scenes || []) {
      for (const element of scene.elements || []) {
        if (element.containerPreview?.variant === 'list') {
          listScrollOffsets.set(element.id, Number(element.containerPreview.scrollOffset) || 0);
        }
        initializeControlRuntime(element);
      }
    }
    renderAll();
    vscode.postMessage({ type: 'resetPreview' });
  }

  function pageForLabel(sourceLabel) {
    return (model?.pages || []).find(page => page.sourceLabel === sourceLabel) || null;
  }

  function renderScene() {
    closeLocalInputDialog();
    const scene = currentScene();
    clearAnimationTimers();
    renderLayers();
    hideDialogTooltip();
    elements.dialogCanvas.textContent = '';
    const origin = document.createElement('div');
    origin.className = 'canvas-origin';
    const contentOrigin = mainDialogContentOrigin(scene);
    const knownOriginAxes = Number(contentOrigin.knownX) + Number(contentOrigin.knownY);
    origin.dataset.originSpace = knownOriginAxes === 2
      ? 'dialog'
      : knownOriginAxes === 1 ? 'dialog-partial' : 'canvas';
    origin.style.left = `${(contentOrigin.knownX ? contentOrigin.x : 0) - 4}px`;
    origin.style.top = `${(contentOrigin.knownY ? contentOrigin.y : 0) - 4}px`;
    origin.title = knownOriginAxes === 2
      ? '对话框原点 0,0'
      : knownOriginAxes === 1 ? '对话框原点仅一轴可静态确定' : '画布原点 0,0';
    elements.dialogCanvas.appendChild(origin);
    elements.emptyRun.classList.toggle('hidden', !isRunMode() || Boolean(scene?.elements.length || scene?.background || scene?.addDlgWindow));
    resizeCanvasToContents();

    if (!scene) {
      refreshPlaybackUI();
      elements.sceneTitle.textContent = '当前页面没有可显示的界面';
      elements.conditionText.textContent = '';
      elements.conditionSection.classList.add('hidden');
      renderVariableList(null);
      renderDiagnostics(null);
      return;
    }
    const sourceLabel = scene.sourceLabel || scene.title || 'NPC 界面';
    elements.sceneTitle.textContent = scene.executionPreview
      ? `本地执行顺序 · 只读 · ${sourceLabel.replace(/^执行顺序\s*·\s*/u, '')}`
      : sourceLabel;
    const conditionText = formatPageConditions(scene);
    elements.conditionText.textContent = conditionText;
    elements.conditionSection.classList.toggle('hidden', !conditionText);
    renderBackground(scene.background);
    renderAddDlgWindow(scene.addDlgWindow);
    if (!componentState || componentState.scene !== scene) {
      componentState = { scene, hidden: new Set(), images: new Map(), clicks: new Map() };
      for (const marker of scene.elements || []) {
        if (!marker.componentActions) continue;
        if (!marker.componentTriggerId) applyComponentActions(marker);
        else {
          const clicks = componentState.clicks;
          if (!clicks.has(marker.componentTriggerId)) clicks.set(marker.componentTriggerId, []);
          clicks.get(marker.componentTriggerId).push(marker);
        }
      }
    }
    const rendered = [];
    for (const element of scene.elements || []) {
      if (['gom-full', 'gom-oninit', 'gom-onclick'].includes(element.statementId)) continue;
      rendered.push({ element, wrapper: renderCanvasElement(componentWithImages(element), scene) });
    }
    refreshPaintGeometry(rendered, scene);
    if (document.fonts?.status === 'loading') {
      document.fonts.ready.then(() => {
        if (origin.isConnected) refreshPaintGeometry(rendered, scene);
      });
    }
    refreshComponentVisibility();
    schedulePlayback();
    renderVariableList(scene);
    renderDiagnostics(scene);
  }

  // 组件动作只改变本页预览。保留隐藏节点，重新显示时输入框的值也会保留。
  function applyComponentActions(marker) {
    for (const action of marker.componentActions) {
      if (action.operation === 'SHOW') componentState.hidden.delete(action.targetId);
      else if (action.operation === 'HIDE') componentState.hidden.add(action.targetId);
      else {
        const layer = marker.assetLayers?.[action.layerIndex];
        if (!layer) continue;
        if (!componentState.images.has(action.targetId)) componentState.images.set(action.targetId, {});
        componentState.images.get(action.targetId)[action.operation] = layer;
      }
    }
  }

  function componentWithImages(element) {
    const images = componentState.images.get(element.id);
    if (!images) return element;
    const updated = { ...element, assetLayers: [...(element.assetLayers || [])] };
    if (images.IMAGEUP) {
      updated.assetRef = images.IMAGEUP.assetRef;
      updated.asset = images.IMAGEUP.asset;
    }
    if (images.IMAGEHOT) updated.assetLayers.unshift({ ...images.IMAGEHOT, role: 'hover' });
    if (images.IMAGEDOWN) updated.assetLayers.unshift({ ...images.IMAGEDOWN, role: 'pressed' });
    return updated;
  }

  function refreshComponentVisibility() {
    if (!componentState) return;
    const byId = new Map(componentState.scene.elements.map(element => [element.id, element]));
    for (const wrapper of elements.dialogCanvas.querySelectorAll('[data-element-id]')) {
      let item = byId.get(wrapper.dataset.elementId);
      const seen = new Set();
      let hidden = false;
      while (item && !seen.has(item.id)) {
        if (componentState.hidden.has(item.id) || (!isRunMode() && hiddenLayers.has(item.id))) { hidden = true; break; }
        seen.add(item.id);
        item = byId.get(item.parentElementId);
      }
      wrapper.style.visibility = hidden ? 'hidden' : '';
    }
    syncSelectionOutline();
  }

  function renderVariableList(scene) {
    elements.variableList.textContent = '';
    const variables = scene?.resolvedVariables || [];
    elements.variableSection.classList.toggle('hidden', variables.length === 0);
    if (variables.length === 0) {
      return;
    }
    for (const variable of variables) {
      const row = document.createElement('div');
      row.className = `variable-row ${variable.status}`;
      const name = document.createElement('strong');
      name.textContent = variable.name;
      const value = document.createElement('span');
      value.textContent = variable.value === '' ? '(空)' : variable.value;
      value.title = variable.value || '(空)';
      const source = document.createElement('small');
      source.textContent = variable.localPreview ? '本地预览输入（非源码静态证明）' : variable.status === 'resolved'
        ? `${variable.sourceLabel || '脚本'}${variable.sourceLine ? ` 第 ${variable.sourceLine} 行` : ''}`
        : '无法静态确定，已使用默认值';
      row.append(name, value, source);
      elements.variableList.appendChild(row);
    }
  }

  function renderBackground(background) {
    if (!background) return;
    const assetReady = background.asset?.status === 'ready' && background.asset.url;
    const hasNineGridSource = Boolean(background.nineGrid);
    const nineGrid = background.nineGrid?.enabled === true;
    const geometry = dialogBackgroundGeometry(background);
    const { width, height } = geometry;
    const wrapper = document.createElement('section');
    wrapper.className = `dialog-background-preview background-${background.status || 'static'}`;
    wrapper.style.left = `${geometry.left}px`;
    wrapper.style.top = `${geometry.top}px`;
    wrapper.style.width = `${width}px`;
    wrapper.style.height = `${height}px`;
    wrapper.dataset.backgroundCommand = background.command || 'OPENMERCHANTBIGDLG';
    wrapper.dataset.backgroundStatus = background.status || 'static';
    wrapper.dataset.backgroundRuntimeScope = 'local';
    setBackgroundDataset(wrapper, 'backgroundWillIndex', background.willIndex);
    setBackgroundDataset(wrapper, 'backgroundImageIndex', background.imageIndex);
    setBackgroundDataset(wrapper, 'backgroundMovable', background.movable);
    setBackgroundDataset(wrapper, 'backgroundPosition', background.position);
    setBackgroundDataset(wrapper, 'backgroundOffsetX', geometry.offset.x);
    setBackgroundDataset(wrapper, 'backgroundOffsetY', geometry.offset.y);
    setBackgroundDataset(wrapper, 'backgroundShowClose', background.showCloseButton);
    setBackgroundDataset(wrapper, 'backgroundCloseX', background.closeButtonX);
    setBackgroundDataset(wrapper, 'backgroundCloseY', background.closeButtonY);
    setBackgroundDataset(wrapper, 'backgroundIndependentWindow', background.independentWindow);
    setBackgroundDataset(wrapper, 'backgroundContinueUse', background.continueUse);
    if (Array.isArray(background.dynamicFields) && background.dynamicFields.length) {
      wrapper.dataset.backgroundDynamicFields = background.dynamicFields.join(',');
    }
    if (Array.isArray(background.invalidFields) && background.invalidFields.length) {
      wrapper.dataset.backgroundInvalidFields = background.invalidFields.join(',');
    }
    if (hasNineGridSource) {
      wrapper.dataset.backgroundNineGrid = 'true';
      wrapper.dataset.backgroundNineGridEnabled = nineGrid ? 'true' : 'unknown';
      wrapper.dataset.backgroundNineGridWidth = String(background.nineGrid.targetWidth || '');
      wrapper.dataset.backgroundNineGridHeight = String(background.nineGrid.targetHeight || '');
      wrapper.dataset.backgroundNineGridRendering = background.nineGrid.rendering || 'partial-simulation';
    }

    if (assetReady) {
      const image = document.createElement('img');
      image.className = `dialog-background${nineGrid ? ' dialog-background-nine-grid' : ''}`;
      image.src = background.asset.url;
      image.alt = background.asset.archiveLabel || '对话框背景';
      image.title = background.asset.archiveLabel || '';
      image.draggable = false;
      image.style.left = `${background.asset.offsetX || 0}px`;
      image.style.top = `${background.asset.offsetY || 0}px`;
      if (nineGrid) {
        image.style.width = `${width}px`;
        image.style.height = `${height}px`;
      }
      wrapper.appendChild(image);
    } else {
      const placeholder = document.createElement('div');
      placeholder.className = 'background-placeholder';
      placeholder.textContent = background.status === 'dynamic'
        ? '背景待输入'
        : background.status === 'invalid' ? '背景参数无效' : '背景素材缺失';
      wrapper.appendChild(placeholder);
    }

    if (
      background.showCloseButton === true
      && Number.isFinite(Number(background.closeButtonX))
      && Number.isFinite(Number(background.closeButtonY))
    ) {
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'dialog-background-close-marker';
      close.style.left = `${Number(background.closeButtonX)}px`;
      close.style.top = `${Number(background.closeButtonY)}px`;
      close.textContent = '×';
      close.title = '关闭位置';
      close.setAttribute('aria-label', close.title);
      close.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
      });
      wrapper.appendChild(close);
    }

    const boundary = document.createElement('div');
    boundary.className = 'dialog-background-runtime-boundary';
    boundary.textContent = [
      ...(Array.isArray(background.warnings) ? background.warnings : []),
      background.warning,
      background.asset?.message,
      hasNineGridSource
        ? 'Partial simulation：九宫格仅按已证明的目标几何缩放展示，源图切片算法未公开'
        : undefined,
      '仅本地展示，不执行关闭、移动或客户端窗口命令',
    ].filter(Boolean).filter((value, index, values) => values.indexOf(value) === index).join('；');
    const backgroundHint = '对话框背景';
    wrapper.title = backgroundHint;
    wrapper.setAttribute('aria-label', backgroundHint);
    wrapper.appendChild(boundary);
    if (background.offsetBinding?.id) {
      wrapper.dataset.coordinateBindingId = background.offsetBinding.id;
    }
    elements.dialogCanvas.appendChild(wrapper);
    renderCoordinateBindingHandle(background.offsetBinding, background, {
      x: geometry.left,
      y: geometry.top,
    });
  }

  function dialogBackgroundGeometry(background) {
    const assetReady = background?.asset?.status === 'ready' && background.asset.url;
    const nineGrid = background?.nineGrid?.enabled === true;
    const width = nineGrid && Number(background.nineGrid.targetWidth) > 0
      ? Number(background.nineGrid.targetWidth)
      : assetReady && Number(background.asset.width) > 0
        ? Number(background.asset.width)
        : 420;
    const height = nineGrid && Number(background.nineGrid.targetHeight) > 0
      ? Number(background.nineGrid.targetHeight)
      : assetReady && Number(background.asset.height) > 0
        ? Number(background.asset.height)
        : 300;
    const clientWidth = Number(model?.clientWidth) > 0 ? Number(model.clientWidth) : 800;
    const clientHeight = Number(model?.clientHeight) > 0 ? Number(model.clientHeight) : 600;
    const origin = dialogBackgroundOrigin(
      background?.position,
      clientWidth,
      clientHeight,
      width,
      height
    );
    const offset = coordinateBindingPosition(
      background?.offsetBinding,
      background?.offsetX,
      background?.offsetY
    );
    return {
      width,
      height,
      origin,
      offset,
      left: origin.x + offset.x,
      top: origin.y + offset.y,
    };
  }

  function mainDialogContentOrigin(scene) {
    const background = scene?.background;
    // AddDlg has its own independently modeled window/content origins. Its
    // companion background must never be applied a second time to child nodes.
    if (!background || scene?.addDlgWindow) return unknownDialogContentOrigin();
    const blockedFields = new Set([
      ...(background.dynamicFields || []),
      ...(background.invalidFields || []),
    ]);
    const position = background.position;
    if (blockedFields.has('position')) return unknownDialogContentOrigin();
    if (!Number.isInteger(position) || position < 0 || position > 4) {
      if (position !== undefined && position !== null) return unknownDialogContentOrigin();
    }
    const effectivePosition = Number.isInteger(position) ? position : 0;
    const nineGridStateUnknown = Boolean(background.nineGrid)
      && blockedFields.has('nine-grid-enabled');
    const nineGrid = background.nineGrid?.enabled === true && !nineGridStateUnknown;
    const width = nineGridStateUnknown
      ? NaN
      : nineGrid
        ? Number(background.nineGrid.targetWidth)
        : background.asset?.status === 'ready' ? Number(background.asset.width) : NaN;
    const height = nineGridStateUnknown
      ? NaN
      : nineGrid
        ? Number(background.nineGrid.targetHeight)
        : background.asset?.status === 'ready' ? Number(background.asset.height) : NaN;
    const widthKnown = Number.isFinite(width) && width > 0;
    const heightKnown = Number.isFinite(height) && height > 0;
    const anchorXKnown = effectivePosition === 0 || effectivePosition === 2
      || ((effectivePosition === 1 || effectivePosition === 3 || effectivePosition === 4) && widthKnown);
    const anchorYKnown = effectivePosition === 0 || effectivePosition === 1
      || ((effectivePosition === 2 || effectivePosition === 3 || effectivePosition === 4) && heightKnown);
    const offsetXKnown = coordinateAxisKnown(
      background.offsetBinding,
      'x',
      background.offsetX === undefined ? 0 : background.offsetX
    )
      && !blockedFields.has('offset-x');
    const offsetYKnown = coordinateAxisKnown(
      background.offsetBinding,
      'y',
      background.offsetY === undefined ? 0 : background.offsetY
    )
      && !blockedFields.has('offset-y');
    const knownX = anchorXKnown && offsetXKnown;
    const knownY = anchorYKnown && offsetYKnown;
    const canvasWidth = Number(model?.clientWidth) > 0 ? Number(model.clientWidth) : 800;
    const canvasHeight = Number(model?.clientHeight) > 0 ? Number(model.clientHeight) : 600;
    const anchorX = effectivePosition === 1 || effectivePosition === 3
      ? canvasWidth - width
      : effectivePosition === 4 ? (canvasWidth - width) / 2 : 0;
    const anchorY = effectivePosition === 2 || effectivePosition === 3
      ? canvasHeight - height
      : effectivePosition === 4 ? (canvasHeight - height) / 2 : 0;
    const offset = coordinateBindingPosition(
      background.offsetBinding,
      background.offsetX,
      background.offsetY
    );
    return {
      x: knownX ? anchorX + offset.x : 0,
      y: knownY ? anchorY + offset.y : 0,
      knownX,
      knownY,
      known: knownX && knownY,
    };
  }

  function unknownDialogContentOrigin() {
    return { x: 0, y: 0, knownX: false, knownY: false, known: false };
  }

  function coordinateAxisKnown(binding, axis, fallback) {
    const coordinate = binding?.[axis];
    return coordinate
      ? coordinate.displayValue !== undefined && coordinate.displayValue !== null
        && Number.isFinite(Number(coordinate.displayValue))
      : fallback !== undefined && fallback !== null && Number.isFinite(Number(fallback));
  }

  function setBackgroundDataset(wrapper, name, value) {
    if (value === undefined || value === null) return;
    wrapper.dataset[name] = String(value);
  }

  function dialogBackgroundOrigin(position, canvasWidth, canvasHeight, width, height) {
    const right = canvasWidth - width;
    const bottom = canvasHeight - height;
    if (position === 1) return { x: right, y: 0 };
    if (position === 2) return { x: 0, y: bottom };
    if (position === 3) return { x: right, y: bottom };
    if (position === 4) return { x: right / 2, y: bottom / 2 };
    return { x: 0, y: 0 };
  }

  function coordinatePairKnown(binding, fallbackX, fallbackY) {
    if (binding?.x && binding?.y) {
      return Number.isFinite(binding.x.displayValue) && Number.isFinite(binding.y.displayValue);
    }
    return Number.isFinite(fallbackX) && Number.isFinite(fallbackY);
  }

  function coordinateBindingPosition(binding, fallbackX, fallbackY) {
    const draft = binding?.id ? drafts.get(binding.id) : undefined;
    if (draft) return { x: draft.x, y: draft.y };
    return {
      x: Number.isFinite(binding?.x?.displayValue)
        ? Number(binding.x.displayValue)
        : Number.isFinite(fallbackX) ? Number(fallbackX) : 0,
      y: Number.isFinite(binding?.y?.displayValue)
        ? Number(binding.y.displayValue)
        : Number.isFinite(fallbackY) ? Number(fallbackY) : 0,
    };
  }

  function coordinateBindingSourceKind(binding) {
    const normalize = value => String(value || '')
      .replaceAll('\\', '/')
      .replace(/^\/\/\?\//, '')
      .toLowerCase();
    const pathMatches = binding?.sourceFilePath && model?.filePath
      && normalize(binding.sourceFilePath) === normalize(model.filePath);
    const uriMatches = binding?.sourceUri && model?.uri
      && normalize(binding.sourceUri) === normalize(model.uri);
    if (pathMatches || uriMatches) return 'primary';
    if ((binding?.sourceFilePath && model?.filePath) || (binding?.sourceUri && model?.uri)) {
      return 'external-companion';
    }
    return binding?.sourceKind || 'external-companion';
  }

  function coordinateBindingEditable(binding) {
    return binding?.editable === true && coordinateBindingSourceKind(binding) === 'primary';
  }

  function coordinateBindingElement(binding, owner) {
    if (!binding?.id || !binding.x || !binding.y) return null;
    const labels = {
      'adddlg-window-origin': ['AddDlg 窗口原点', 'W'],
      'adddlg-content-origin': ['AddDlg 内容原点', 'C'],
      'dialog-background-offset': ['对话背景偏移', 'B'],
    };
    const [description, glyph] = labels[binding.targetKind] || ['坐标绑定', '+'];
    const sourceKind = coordinateBindingSourceKind(binding);
    const base = {
      x: Number(binding.x.displayValue),
      y: Number(binding.y.displayValue),
    };
    return {
      id: binding.id,
      statementId: 'coordinate-binding',
      token: owner?.command || description,
      description,
      kind: 'generic',
      raw: owner?.raw || binding.sourceRange?.original || '',
      lineNumber: owner?.lineNumber || 0,
      sourceRange: binding.sourceRange || owner?.sourceRange,
      sourceUri: binding.sourceUri,
      sourceFilePath: binding.sourceFilePath,
      sourceDocumentVersion: binding.sourceDocumentVersion,
      coordinateMode: 'absolute',
      sourceCoordinateBiasX: 0,
      sourceCoordinateBiasY: 0,
      editable: coordinateBindingEditable(binding),
      x: binding.x,
      y: binding.y,
      localLayoutX: base.x,
      localLayoutY: base.y,
      layoutX: base.x,
      layoutY: base.y,
      width: 14,
      height: 14,
      text: glyph,
      warning: sourceKind === 'primary'
        ? `${description}来自主文档直接数值；可拖动、方向键微调并安全回写对应坐标对`
        : `${description}来自外部 companion；仅允许选择和定位，禁止拖动或写入主文档`,
      coordinateTargetKind: binding.targetKind,
      coordinateSourceKind: sourceKind,
      coordinateBinding: binding,
      coordinateBindingOwner: owner,
    };
  }

  function coordinateBindingElements(scene) {
    if (!scene) return [];
    const windowPreview = scene.addDlgWindow;
    return [
      coordinateBindingElement(windowPreview?.windowOriginBinding, windowPreview),
      coordinateBindingElement(windowPreview?.contentOriginBinding, windowPreview),
      coordinateBindingElement(scene.background?.offsetBinding, scene.background),
    ].filter(Boolean);
  }

  function renderCoordinateBindingHandle(binding, owner, visualPosition) {
    const target = coordinateBindingElement(binding, owner);
    if (!target || !coordinatePairKnown(binding)) return;
    const handle = document.createElement('button');
    handle.type = 'button';
    handle.className = `coordinate-binding-handle coordinate-target-${target.coordinateTargetKind}`
      + `${target.editable ? '' : ' locked'}`
      + `${selectedElementId === target.id ? ' selected' : ''}`;
    handle.dataset.elementId = target.id;
    handle.dataset.coordinateTargetKind = target.coordinateTargetKind;
    handle.dataset.coordinateEditable = String(target.editable);
    handle.dataset.coordinateSourceKind = target.coordinateSourceKind;
    handle.style.left = `${visualPosition.x}px`;
    handle.style.top = `${visualPosition.y}px`;
    handle.textContent = target.text;
    handle.title = target.editable
      ? `${target.description} ${target.x.displayValue},${target.y.displayValue}；拖动或方向键微调`
      : `${target.description} ${target.x.displayValue},${target.y.displayValue}；只读预览`;
    handle.setAttribute('aria-label', handle.title);
    handle.addEventListener('focus', () => selectElement(target.id, false));
    handle.addEventListener('mousedown', event => {
      event.stopPropagation();
      startDrag(event, target);
    });
    handle.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      selectElement(target.id);
    });
    elements.dialogCanvas.appendChild(handle);
  }

  function renderAddDlgWindow(preview) {
    if (!preview) return;
    const positionKnown = coordinatePairKnown(
      preview.windowOriginBinding,
      preview.windowX,
      preview.windowY
    );
    const textOffsetKnown = coordinatePairKnown(
      preview.contentOriginBinding,
      preview.textOffsetX,
      preview.textOffsetY
    );
    const windowOrigin = coordinateBindingPosition(
      preview.windowOriginBinding,
      preview.windowX,
      preview.windowY
    );
    const contentOffset = coordinateBindingPosition(
      preview.contentOriginBinding,
      preview.textOffsetX,
      preview.textOffsetY
    );
    const asset = preview.asset;
    const assetReady = asset?.status === 'ready' && asset.url;
    const width = assetReady && Number(asset.width) > 0 ? Number(asset.width) : 420;
    const height = assetReady && Number(asset.height) > 0 ? Number(asset.height) : 300;
    const panel = document.createElement('section');
    panel.className = `adddlg-window${positionKnown ? '' : ' uncertain-position'}`;
    panel.style.left = `${positionKnown ? windowOrigin.x : 0}px`;
    panel.style.top = `${positionKnown ? windowOrigin.y : 0}px`;
    panel.style.width = `${width}px`;
    panel.style.height = `${height}px`;
    panel.dataset.adddlgWindowId = preview.id || '';
    panel.dataset.dialogId = preview.dialogId === undefined ? '' : String(preview.dialogId);
    panel.dataset.partialSimulation = 'true';
    panel.dataset.positionKnown = String(positionKnown);
    panel.dataset.textOffsetKnown = String(textOffsetKnown);
    panel.dataset.createPosition = preview.createPosition === undefined
      ? '' : String(preview.createPosition);
    panel.dataset.createPositionLabel = preview.createPositionLabel || '';
    panel.dataset.movable = preview.movable === undefined ? 'unknown' : String(preview.movable);
    panel.dataset.displayMode = String(preview.displayMode ?? 0);
    panel.dataset.popupDirection = String(preview.popupDirection ?? 0);
    panel.dataset.closeOnLeave = String(preview.closeOnLeave === true);
    panel.dataset.closeDelayMs = String(preview.closeDelayMs ?? 300);
    panel.dataset.qfTarget = preview.qfTarget || '';
    panel.dataset.adddlgCommand = preview.command || 'ADDDLG';
    panel.dataset.adddlgContentMode = preview.contentPreview?.mode || '';
    panel.dataset.adddlgContentStatus = preview.contentPreview?.status || '';
    panel.dataset.adddlgDynamicFields = (preview.dynamicFields || []).join(',');
    panel.dataset.adddlgInvalidFields = (preview.invalidFields || []).join(',');
    panel.dataset.deldlgScopes = (preview.closeActions || [])
      .map(action => action.scope || (action.scopeDynamic ? 'dynamic' : action.invalid ? 'invalid' : ''))
      .filter(Boolean)
      .join(',');
    if (preview.contentPreview?.mode === 'external-file') {
      panel.dataset.adddlgExternalPath = preview.contentPreview.raw || '';
      panel.dataset.adddlgExternalAbsolute = preview.contentPreview.absolute === undefined
        ? 'unknown'
        : String(preview.contentPreview.absolute);
    }

    if (assetReady) {
      const image = document.createElement('img');
      image.className = 'adddlg-background-image';
      image.src = asset.url;
      image.alt = asset.archiveLabel || `AddDlg ${preview.dialogId ?? ''} 背景`;
      image.title = asset.archiveLabel || '';
      image.draggable = false;
      image.style.left = `${Number(asset.offsetX) || 0}px`;
      image.style.top = `${Number(asset.offsetY) || 0}px`;
      panel.appendChild(image);
    } else {
      const placeholder = document.createElement('div');
      placeholder.className = 'adddlg-background-placeholder';
      placeholder.textContent = preview.assetRef ? 'AddDlg 背景缺失' : 'AddDlg 背景待输入';
      panel.appendChild(placeholder);
    }

    const contentOrigin = document.createElement('div');
    contentOrigin.className = 'adddlg-content-origin';
    contentOrigin.style.left = `${textOffsetKnown ? contentOffset.x : 0}px`;
    contentOrigin.style.top = `${textOffsetKnown ? contentOffset.y : 0}px`;
    contentOrigin.title = textOffsetKnown
      ? `${preview.contentPreview ? 'LFM 内容' : 'QF 内容'}原点 ${contentOffset.x},${contentOffset.y}`
      : `${preview.contentPreview ? 'LFM 内容' : 'QF 内容'}偏移包含动态值或无效值`;
    panel.appendChild(contentOrigin);

    const closeLinked = (preview.closeActions || []).some(action => (
      !action.dynamic
      && Number.isInteger(action.dialogId)
      && action.dialogId === preview.dialogId
    ));
    const closeAllUsers = (preview.closeActions || []).some(action => (
      action.scope === 'all-users'
      && !action.dynamic
      && action.dialogId === preview.dialogId
    ));
    const status = document.createElement('div');
    status.className = 'adddlg-static-status';
    status.textContent = [
      `${preview.command || 'AddDlg'} #${preview.dialogId ?? '?'}`,
      preview.createPositionLabel || '宿主未知',
      'Partial simulation',
      preview.movable === true ? '客户端可移动' : preview.movable === false ? '固定' : '移动状态未知',
      `显示模式 ${preview.displayMode ?? 0}`,
      `方向 ${preview.popupDirection ?? 0}`,
      closeLinked
        ? `DelDlg 已关联${closeAllUsers ? '（全服范围，仅展示）' : ''}`
        : 'DelDlg 未静态确认',
    ].join(' · ');
    panel.appendChild(status);

    const boundary = document.createElement('div');
    boundary.className = 'adddlg-runtime-boundary';
    boundary.textContent = [...new Set([
      '仅静态几何；未模拟真实宿主、悬停命中与渐缓曲线',
      asset?.message,
      ...(preview.warnings || []),
    ].filter(Boolean))].join('；');
    panel.appendChild(boundary);
    const addDlgHint = 'AddDlg 窗口';
    panel.title = addDlgHint;
    panel.setAttribute('aria-label', addDlgHint);
    elements.dialogCanvas.appendChild(panel);
    renderCoordinateBindingHandle(preview.windowOriginBinding, preview, windowOrigin);
    renderCoordinateBindingHandle(preview.contentOriginBinding, preview, {
      x: windowOrigin.x + contentOffset.x,
      y: windowOrigin.y + contentOffset.y,
    });
  }

  function addDlgElementPosition(element, position, preview) {
    if (!preview
      || !coordinatePairKnown(preview.windowOriginBinding, preview.windowX, preview.windowY)
      || !coordinatePairKnown(
        preview.contentOriginBinding,
        preview.textOffsetX,
        preview.textOffsetY
      )) {
      return position;
    }
    let root = element;
    const visited = new Set();
    while (root.parentElementId && !visited.has(root.parentElementId)) {
      visited.add(root.parentElementId);
      const parent = findElement(root.parentElementId);
      if (!parent) break;
      root = parent;
    }
    const windowOrigin = coordinateBindingPosition(
      preview.windowOriginBinding,
      preview.windowX,
      preview.windowY
    );
    const contentOrigin = coordinateBindingPosition(
      preview.contentOriginBinding,
      preview.textOffsetX,
      preview.textOffsetY
    );
    const windowX = windowOrigin.x;
    const windowY = windowOrigin.y;
    const textOffsetX = contentOrigin.x;
    const textOffsetY = contentOrigin.y;
    if (root.coordinateMode === 'flow') {
      return {
        x: position.x + windowX + textOffsetX - ((Number(model?.offsets?.menuX) || 0) + 18),
        y: position.y + windowY + textOffsetY - ((Number(model?.offsets?.menuY) || 0) + 24),
      };
    }
    if (root.coordinateMode === 'relative') {
      return {
        x: position.x + windowX + textOffsetX - (Number(model?.offsets?.memoX) || 0),
        y: position.y + windowY + textOffsetY - (Number(model?.offsets?.memoY) || 0),
      };
    }
    return position;
  }

  function sceneElementVisualPosition(element, scene) {
    const position = visualPositionFor(element, positionFor(element.id, element));
    if (scene?.addDlgWindow) {
      return addDlgElementPosition(element, position, scene.addDlgWindow);
    }
    // 996PC Img bg=1 show=N and every child attached through children={}
    // were already reflowed into absolute 800x600 canvas coordinates by the
    // parser. Applying the main-dialog origin here would translate that whole
    // subtree a second time when both background systems occur in one scene.
    if (belongsToShowPositionedBackgroundSubtree(element, scene)) return position;
    const origin = mainDialogContentOrigin(scene);
    return {
      x: position.x + (origin.knownX ? origin.x : 0),
      y: position.y + (origin.knownY ? origin.y : 0),
    };
  }

  function belongsToShowPositionedBackgroundSubtree(element, scene) {
    if (!scene || !element) return false;
    let subtreeIds = showPositionedSubtreeCache.get(scene);
    if (!subtreeIds) {
      subtreeIds = new Set();
      const children = new Map();
      const roots = [];
      for (const candidate of scene.elements || []) {
        if (candidate.parentElementId) {
          const values = children.get(candidate.parentElementId) || [];
          values.push(candidate);
          children.set(candidate.parentElementId, values);
        }
        const show = candidate.imagePreview?.showPosition;
        if (candidate.imagePreview?.background === true
          && Number.isInteger(show) && show >= 0 && show <= 4) {
          roots.push(candidate);
        }
      }
      const pending = [...roots];
      while (pending.length) {
        const candidate = pending.pop();
        if (!candidate || subtreeIds.has(candidate.id)) continue;
        subtreeIds.add(candidate.id);
        pending.push(...(children.get(candidate.id) || []));
      }
      showPositionedSubtreeCache.set(scene, subtreeIds);
    }
    return subtreeIds.has(element.id);
  }

  function renderCanvasElement(element, scene) {
    const position = sceneElementVisualPosition(element, scene);
    const visualSize = elementVisualSize(element);
    const canvasBox = elementCanvasBox(element, position, visualSize);
    const wrapper = document.createElement('div');
    wrapper.className = `canvas-element kind-${element.kind}${canEditPosition(element) ? '' : ' locked'}${selectedElementId === element.id ? ' selected' : ''}`;
    wrapper.dataset.elementId = element.id;
    if (element.sizePreview?.width?.mode) {
      wrapper.dataset.sizeWidthMode = element.sizePreview.width.mode;
    }
    if (element.sizePreview?.height?.mode) {
      wrapper.dataset.sizeHeightMode = element.sizePreview.height.mode;
    }
    const legacyCenter = element.layoutPreview;
    if (legacyCenter?.legacyCenterX || legacyCenter?.legacyCenterY) {
      wrapper.dataset.legacyCenterX = String(legacyCenter.legacyCenterX === true);
      wrapper.dataset.legacyCenterY = String(legacyCenter.legacyCenterY === true);
      if (Number.isFinite(Number(legacyCenter.legacyCenterOffsetX))) {
        wrapper.dataset.legacyCenterOffsetX = String(Number(legacyCenter.legacyCenterOffsetX));
      }
      if (Number.isFinite(Number(legacyCenter.legacyCenterOffsetY))) {
        wrapper.dataset.legacyCenterOffsetY = String(Number(legacyCenter.legacyCenterOffsetY));
      }
    }
    wrapper.style.left = `${canvasBox.x}px`;
    wrapper.style.top = `${canvasBox.y}px`;
    wrapper.style.width = `${canvasBox.width}px`;
    wrapper.style.height = `${canvasBox.height}px`;
    applyPanelBackgroundPlacement(element, wrapper);
    const interactionHint = element.editable ? '拖动或方向键移动' : '只读';
    const controlLabel = element.token || '控件';
    wrapper.setAttribute('aria-label', `${controlLabel}；${interactionHint}`);
    if (!element.tooltipPreview) wrapper.title = `${controlLabel}；${interactionHint}`;

    if (element.inputPreview) {
      renderInputElement(element, wrapper);
    } else if (element.imageTextPreview) {
      renderImageTextElement(element, wrapper);
    } else if (element.modelPreview) {
      renderDialogModelElement(element, wrapper);
    } else if (element.monsterPreview) {
      renderMonsterElement(element, wrapper);
    } else if (element.imagePreview) {
      renderDialogImageElement(element, wrapper);
    } else if (element.kind === 'text') {
      if (element.textPreview) renderStyledTextElement(element, wrapper);
      else {
        const label = document.createElement('span');
        label.className = 'element-text';
        label.textContent = element.text ?? '';
        if (element.color) label.style.color = element.color;
        wrapper.appendChild(label);
      }
    } else if (element.togglePreview) {
      renderToggleElement(element, wrapper);
    } else if (element.menuPreview) {
      renderMenuElement(element, wrapper);
    } else if (element.costItemPreview) {
      renderCostItemElement(element, wrapper);
    } else if (element.itemPreview) {
      renderItemElement(element, wrapper, visualSize);
    } else if (element.progressPreview) {
      renderProgressElement(element, wrapper, visualSize);
    } else if (element.containerPreview) {
      renderContainerElement(element, wrapper, visualSize);
    } else if (element.animationPreview) {
      renderAnimationElement(element, wrapper);
    } else if (element.kind === 'button' && element.textPreview) {
      renderTextButton(element, wrapper);
    } else if (element.kind === 'button' && hasReadyInteractiveAsset(element)) {
      renderInteractiveAsset(element, wrapper);
    } else if (element.asset?.status === 'ready' && element.asset.url) {
      const image = createAssetImage(element.asset, element.token);
      // Legacy IMG already includes its asset offset in the selectable box.
      if (offsetImageBox(element)) image.style.left = image.style.top = '0px';
      wrapper.appendChild(image);
    } else {
      wrapper.appendChild(createElementPlaceholder(genericElementPlaceholderText(element)));
    }

    if (element.assetStateDiagnostics) renderAssetStateDiagnostics(element, wrapper);
    if (element.addButtonPreview) renderAddButtonPreview(element, wrapper);
    const localMarkers = componentState?.clicks.get(element.id);
    if (localMarkers && model.previewMode !== 'layout') {
      wrapper.style.cursor = 'pointer';
      wrapper.addEventListener('click', () => {
        if (suppressedRuntimeActionClick?.id === element.id && performance.now() <= suppressedRuntimeActionClick.until) return;
        for (const marker of localMarkers) applyComponentActions(marker);
        if (localMarkers.some(marker => marker.componentActions.some(action => action.layerIndex !== undefined))) renderScene();
        else refreshComponentVisibility();
      });
    }
    if (element.runtimeActionPreview) renderRuntimeAction(element, wrapper);

    bindListWheelInteraction(element, wrapper);
    attachDialogTooltip(wrapper, element.tooltipPreview);

    wrapper.addEventListener('mousedown', event => startDrag(event, element));
    wrapper.addEventListener('click', event => {
      event.stopPropagation();
      selectElement(element.id);
    });
    elements.dialogCanvas.appendChild(wrapper);
    return wrapper;
  }

  // Read the final browser fonts in one pass. Neither the source layout nor
  // the client viewport is enlarged by these editor-only measurements.
  function refreshPaintGeometry(rendered, scene) {
    const sizes = rendered.map(({ element, wrapper }) => measureTextHitArea(element, wrapper));
    rendered.forEach(({ element, wrapper }, index) => {
      const size = sizes[index];
      if (size) {
        wrapper.style.width = `${size.width}px`;
        wrapper.style.height = `${size.height}px`;
        wrapper.dataset.localTextPreviewBox = `${size.width}x${size.height}`;
      }
      if (element.parentElementId) applyListViewportClip(element, wrapper, canvasNodeBox(wrapper), scene);
    });
    resizeCanvasToContents();
  }

  function measureTextHitArea(element, wrapper) {
    const clientAtlas = wrapper.dataset.clientAtlasPreview === 'true';
    if ((!clientAtlas && element.kind !== 'text') || wrapper.classList.contains('text-scroll-preview')) return;
    const label = clientAtlas ? wrapper : wrapper.querySelector('.element-text');
    if (!label) return;
    const labelRect = label.getBoundingClientRect();
    const { width: currentWidth, height: currentHeight } = elementVisualSize(element);
    const renderScale = Number(zoom) > 0 ? Number(zoom) : 1;
    // Atlas diagnostics are opt-in overlays, not part of the display hit box.
    // Measuring wrapper.scrollWidth would include their long off-box captions.
    const paintRects = clientAtlas ? [...wrapper.querySelectorAll(
      '.image-text-atlas-cell, .image-text-glyph-placeholder, .image-text-value-fallback'
    )].map(node => node.getBoundingClientRect()) : [];
    const paintWidth = clientAtlas
      ? Math.max(0, ...paintRects.map(rect => (rect.right - labelRect.left) / renderScale))
      : label.scrollWidth;
    const paintHeight = clientAtlas
      ? Math.max(0, ...paintRects.map(rect => (rect.bottom - labelRect.top) / renderScale))
      : label.scrollHeight;
    const width = dialogControlUsesDeclaredSize(element, 'width') ? currentWidth : Math.ceil(Math.max(
      currentWidth,
      paintWidth,
      labelRect.width / renderScale
    ));
    const height = dialogControlUsesDeclaredSize(element, 'height') ? currentHeight : Math.ceil(Math.max(
      currentHeight,
      paintHeight,
      labelRect.height / renderScale
    ));
    return { width, height };
  }

  function canvasNodeBox(node) {
    return {
      x: Number.parseFloat(node.style.left) || 0, y: Number.parseFloat(node.style.top) || 0,
      width: Number.parseFloat(node.style.width) || 0, height: Number.parseFloat(node.style.height) || 0,
    };
  }

  function resizeCanvasToContents() {
    const canvas = elements.dialogCanvas;
    let left = 0, top = 0, right = model?.canvasWidth || 800, bottom = model?.canvasHeight || 600;
    for (const node of canvas.children) {
      if (node.dataset.listClip === 'outside' || node.classList.contains('canvas-origin')
        || node.classList.contains('coordinate-binding-handle')
        || node.classList.contains('canvas-selection-outline')) continue;
      const box = canvasNodeBox(node);
      if (!box.width || !box.height) continue;
      const bg = node.classList.contains('dialog-background-preview') && node.querySelector('.dialog-background');
      const dx = bg ? Number.parseFloat(bg.style.left) || 0 : 0;
      const dy = bg ? Number.parseFloat(bg.style.top) || 0 : 0;
      left = Math.min(left, box.x + Math.min(dx, 0) + Number(node.dataset.listClipLeft || 0) - 4);
      top = Math.min(top, box.y + Math.min(dy, 0) + Number(node.dataset.listClipTop || 0) - 4);
      right = Math.max(right, box.x + box.width + Math.max(dx, 0) - Number(node.dataset.listClipRight || 0) + 6);
      bottom = Math.max(bottom, box.y + box.height + Math.max(dy, 0) - Number(node.dataset.listClipBottom || 0) + 6);
    }
    // Bound each side to the parser's maximum. Negative positions get extra
    // stage space, while the drag delta and saved coordinates stay untouched.
    canvasInsetX = left < -4 ? Math.min(4096, Math.ceil(-left)) : 0;
    canvasInsetY = top < -4 ? Math.min(4096, Math.ceil(-top)) : 0;
    const width = canvasInsetX + Math.min(4096, Math.ceil(right));
    const height = canvasInsetY + Math.min(4096, Math.ceil(bottom));
    canvas.style.setProperty('--canvas-inset-x', `${canvasInsetX}px`);
    canvas.style.setProperty('--canvas-inset-y', `${canvasInsetY}px`);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    applyCanvasZoom(width, height);
    elements.canvasSize.textContent = `${width} × ${height}`;
    syncSelectionOutline();
  }

  function applyCanvasZoom(width, height) {
    elements.dialogCanvas.style.transform = `scale(${zoom})`;
    elements.zoomValue.textContent = `${Math.round(zoom * 100)}%`;
    elements.canvasStage.style.width = `${Math.ceil(width * zoom)}px`;
    elements.canvasStage.style.height = `${Math.ceil(height * zoom)}px`;
  }

  function visualPositionFor(element, position) {
    let x = position.x;
    let y = position.y;
    const visited = new Set();
    let parentId = element.parentElementId;
    while (parentId && !visited.has(parentId)) {
      visited.add(parentId);
      const parent = findElement(parentId);
      if (!parent) break;
      if (parent.containerPreview?.variant === 'list') {
        const initial = Number(parent.containerPreview.scrollOffset) || 0;
        const current = listScrollOffset(parent);
        const delta = current - initial;
        if (parent.containerPreview.direction === 'horizontal') x -= delta;
        else y -= delta;
        if (parent.containerPreview.direction === 'both') x -= listScrollOffset(parent, true);
      }
      parentId = parent.parentElementId;
    }
    return { x, y };
  }

  function applyPanelBackgroundPlacement(element, wrapper) {
    const preview = element.imagePreview;
    if (!preview?.background) return;
    wrapper.classList.add('dialog-panel-background');
    wrapper.dataset.imageBackground = 'true';
    wrapper.style.zIndex = '1';
    const show = Number(preview.showPosition);
    if (!Number.isInteger(show) || show < 0 || show > 4) return;
    wrapper.dataset.imageShowPosition = String(show);
  }

  function renderInputElement(element, wrapper) {
    const preview = element.inputPreview;
    const multiline = preview.mode === 'memo';
    const dynamic = Boolean(preview.dynamicFields?.length);
    const invalid = Boolean(preview.invalidFields?.length);
    const validationFields = new Set(['mode', 'input-id', 'min-length', 'max-length', 'min-value', 'max-value', 'only-chinese', 'error-tips']);
    const blocked = [...(preview.dynamicFields || []), ...(preview.invalidFields || [])].some(field => validationFields.has(field));
    const state = inputStates.get(element.id) || { value: '', touched: false, error: '' };
    inputStates.set(element.id, state);
    const control = document.createElement(multiline ? 'textarea' : 'input');
    wrapper.classList.add('dialog-input-preview', `dialog-input-${preview.mode}`);
    wrapper.dataset.inputCoverage = dynamic
      ? 'runtime-placeholder'
      : invalid
        ? 'invalid-placeholder'
        : 'local-preview';
    if (preview.dynamicFields?.length) {
      wrapper.dataset.inputDynamicFields = preview.dynamicFields.join(',');
    }
    if (preview.invalidFields?.length) {
      wrapper.dataset.inputInvalidFields = preview.invalidFields.join(',');
    }
    control.className = 'dialog-input-control';
    if (!multiline) control.type = preview.mode === 'password' ? 'password' : 'text';
    control.readOnly = blocked;
    control.tabIndex = blocked ? -1 : 0;
    control.spellcheck = false;
    control.autocomplete = 'off';
    control.dataset.inputMode = preview.mode;
    control.value = blocked ? '' : state.value;
    control.setAttribute('aria-invalid', state.error ? 'true' : 'false');
    if (preview.mode === 'number' || preview.mode === 'absolute-number') {
      control.inputMode = 'decimal';
    }
    if (multiline) {
      control.wrap = preview.autoWrap === false ? 'off' : 'soft';
      control.dataset.autoWrap = String(preview.autoWrap !== false);
    }
    if (preview.inputId !== undefined) control.dataset.inputId = String(preview.inputId);
    if (preview.onlyChinese !== undefined) {
      control.dataset.onlyChinese = String(preview.onlyChinese);
    }
    if (preview.placeholder) control.placeholder = preview.placeholder;
    if (Number(preview.minLength) >= 0) control.minLength = Math.trunc(Number(preview.minLength));
    if (Number(preview.maxLength) >= 0) control.maxLength = Math.trunc(Number(preview.maxLength));
    if (preview.minValue !== undefined) control.dataset.minValue = String(preview.minValue);
    if (preview.maxValue !== undefined) control.dataset.maxValue = String(preview.maxValue);
    if (preview.textColor) control.style.color = preview.textColor;
    if (Number(preview.fontSize) > 0) control.style.fontSize = `${Number(preview.fontSize)}px`;
    if (Number(preview.lineHeight) > 0) {
      control.style.lineHeight = `${Number(preview.lineHeight)}px`;
    }
    if (preview.placeholderColor) {
      control.style.setProperty('--dialog-input-placeholder-color', preview.placeholderColor);
    }
    if (preview.transparentBackground) control.style.backgroundColor = 'transparent';
    else if (preview.backgroundColor) control.style.backgroundColor = preview.backgroundColor;
    if (preview.borderless) control.style.border = 'none';
    else if (preview.borderColor) control.style.borderColor = preview.borderColor;
    if (preview.showBackground === true) {
      wrapper.classList.add('dialog-input-default-frame');
    } else if (preview.showBackground === false) {
      wrapper.classList.add('dialog-input-no-frame');
      control.style.backgroundColor = 'transparent';
      control.style.border = 'none';
    }
    const error = document.createElement('div');
    error.className = 'dialog-input-error';
    error.setAttribute('role', 'alert');
    error.setAttribute('aria-live', 'polite');
    error.hidden = !state.error;
    error.textContent = state.error || '';
    wrapper.classList.toggle('dialog-input-has-error', Boolean(state.error));

    const boundary = document.createElement('div');
    boundary.className = 'dialog-input-local-boundary';
    if (dynamic && blocked) {
      boundary.textContent = '运行时参数未知，已禁用本地输入；仅作占位，不提交服务器';
    } else if (invalid && blocked) {
      boundary.textContent = '输入参数无效，已禁用本地输入；不截断或猜测，不提交服务器';
    } else if (dynamic || invalid) {
      boundary.textContent = '外观使用预览样式；可本地填写，不提交服务器';
    } else {
      boundary.textContent = '仅本地预览，不提交服务器';
    }
    const dragHandle = element.editable ? document.createElement('span') : undefined;
    if (dragHandle) {
      dragHandle.className = 'dialog-input-drag-handle';
      dragHandle.tabIndex = 0;
      dragHandle.setAttribute('role', 'button');
      dragHandle.setAttribute('aria-label', '选择并拖动输入框；方向键微调坐标');
      dragHandle.title = '拖动输入框；选中后可用方向键微调坐标';
      dragHandle.addEventListener('focus', () => selectElement(element.id, false));
    }
    wrapper.append(control, error, boundary, ...(dragHandle ? [dragHandle] : []));

    const stopCanvasInteraction = event => {
      if (event.type === 'mousedown' || event.type === 'pointerdown' || event.type === 'click') {
        selectElement(element.id, false);
      }
      event.stopPropagation();
    };
    control.addEventListener('focus', () => selectElement(element.id, false));
    for (const eventName of [
      'mousedown', 'mouseup', 'click', 'dblclick', 'pointerdown', 'pointerup', 'keydown', 'keyup',
    ]) {
      control.addEventListener(eventName, stopCanvasInteraction);
    }
    if (!blocked) {
      control.addEventListener('input', event => {
        event.stopPropagation();
        let value = control.value;
        if (preview.mode === 'absolute-number' && /^\d+$/.test(value)) {
          value = value.replace(/^0+(?=\d)/, '');
          control.value = value;
        }
        state.value = value;
        state.touched = true;
        state.error = inputValidationError(preview, value);
        updateInputValidation(wrapper, control, state.error);
      });
    }
  }

  function inputValidationError(preview, value) {
    if (!preview.errorTips) return '';
    const error = String(preview.errorTips);
    const length = Array.from(value).length;
    if (preview.onlyChinese === true
      && value.length > 0
      && !/^[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+$/u.test(value)) {
      return error;
    }
    if (preview.mode === 'number') {
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) return error;
      const number = Number(value);
      if (!Number.isFinite(number)) return error;
      if (preview.minValue !== undefined && number < Number(preview.minValue)) return error;
      if (preview.maxValue !== undefined && number > Number(preview.maxValue)) return error;
    }
    if (preview.mode === 'absolute-number' && !/^\d+$/.test(value)) return error;
    if (preview.minLength !== undefined && length < Number(preview.minLength)) return error;
    if (preview.maxLength !== undefined && length > Number(preview.maxLength)) return error;
    return '';
  }

  function updateInputValidation(wrapper, control, message) {
    const error = wrapper.querySelector('.dialog-input-error');
    control.setAttribute('aria-invalid', message ? 'true' : 'false');
    wrapper.classList.toggle('dialog-input-has-error', Boolean(message));
    if (!error) return;
    error.textContent = message || '';
    error.hidden = !message;
  }

  function renderRuntimeAction(element, wrapper) {
    const preview = element.runtimeActionPreview;
    const dynamicFields = Array.isArray(preview.dynamicFields) ? preview.dynamicFields : [];
    const invalidFields = Array.isArray(preview.invalidFields) ? preview.invalidFields : [];
    const blocked = dynamicFields.length > 0 || invalidFields.length > 0;
    const submitIds = Array.isArray(preview.submitInputIds) ? preview.submitInputIds : [];
    const linkParameters = Array.isArray(preview.parameters) ? preview.parameters : [];
    const actionTrigger = preview.trigger || 'click';
    const hasAction = submitIds.length > 0
      || Boolean(preview.link || preview.doubleClickLink || preview.reload);
    const interactiveTrigger = actionTrigger === 'click' || actionTrigger === 'double-click';
    const hasTextLinkVisual = Boolean(preview.link || preview.doubleClickLink)
      || dynamicFields.includes('link')
      || invalidFields.includes('link');
    if (
      (element.kind === 'text' || element.kind === 'flow-text')
      && hasTextLinkVisual
    ) {
      wrapper.classList.add('text-action-link');
    }
    const state = runtimeActionStates.get(element.id) || { status: 'idle', summary: '' };

    wrapper.dataset.runtimeActionScope = 'local';
    wrapper.dataset.runtimeTrigger = actionTrigger;
    wrapper.dataset.runtimeSubmitInputs = submitIds.join(',');
    wrapper.dataset.runtimeLink = preview.link || '';
    wrapper.dataset.runtimeLinkParameters = JSON.stringify(linkParameters);
    wrapper.dataset.runtimeDoubleClickLink = preview.doubleClickLink || '';
    wrapper.dataset.runtimeReload = preview.reload === undefined ? '' : String(preview.reload);
    wrapper.dataset.runtimeDelay = preview.delay === undefined ? '' : String(preview.delay);
    wrapper.dataset.runtimeCount = preview.count === undefined ? '' : String(preview.count);
    wrapper.dataset.runtimeDelayUnit = preview.delayUnit || '';
    wrapper.dataset.runtimeActionInteractive = String(!blocked && hasAction && interactiveTrigger);
    wrapper.dataset.runtimeActionStatus = state.status || 'idle';
    if (dynamicFields.length) wrapper.dataset.runtimeActionDynamicFields = dynamicFields.join(',');
    if (invalidFields.length) wrapper.dataset.runtimeActionInvalidFields = invalidFields.join(',');

    const boundary = document.createElement('div');
    boundary.className = 'runtime-action-boundary';
    const details = [];
    if (submitIds.length) details.push(`submitInput=${submitIds.join(',')}`);
    if (preview.link) details.push(`link=${preview.link}`);
    if (linkParameters.length) details.push(`parameters=${linkParameters.join(',')}`);
    if (preview.doubleClickLink) details.push(`dblink=${preview.doubleClickLink}`);
    if (preview.reload !== undefined) details.push(`reload=${preview.reload ? 1 : 0}`);
    if (preview.delay !== undefined) details.push(`delay=${preview.delay}`);
    if (preview.count !== undefined) details.push(`count=${preview.count}`);
    if (preview.delayUnit === 'manual-unspecified') details.push('delay 单位未公开');
    if (dynamicFields.length) {
      details.push(`动态字段 ${dynamicFields.join('、')} 不借用当前值，动作已禁用`);
    }
    if (invalidFields.length) details.push(`无效字段 ${invalidFields.join('、')}，动作已禁用`);
    details.push('仅本地预览，不提交服务器，不执行 @ 标签或刷新真实客户端');
    boundary.textContent = details.join('；');

    const summary = document.createElement('div');
    summary.className = 'runtime-action-summary';
    summary.textContent = state.summary || '';
    summary.title = state.summary || '';
    summary.hidden = !state.summary;
    wrapper.append(boundary, summary);

    const ownsHitArea = !element.togglePreview
      && !element.menuPreview
      && !element.sliderPreview
      && !element.inputPreview;
    if (!ownsHitArea || !hasAction || !interactiveTrigger || model.previewMode === 'layout' || element.executionPreview) return;

    // A disabled full-size button still wins elementFromPoint() and prevents
    // the canvas wrapper from receiving selection/drag events. A blocked
    // runtime action therefore has no hit area at all; action safety and
    // coordinate editability are independent contracts.
    if (blocked) return;

    bindRuntimeActionToWrapper(element, wrapper, actionTrigger);

    const hit = document.createElement('button');
    hit.type = 'button';
    hit.className = 'runtime-action-hitarea';
    hit.dataset.runtimeTrigger = actionTrigger;
    hit.setAttribute('aria-label', '模拟本地点击动作');
    const stop = event => {
      event.preventDefault();
      event.stopPropagation();
    };
    hit.addEventListener('mousedown', stop);
    hit.addEventListener('click', event => {
      stop(event);
      simulateRuntimeAction(element, wrapper, element.localDoubleClickTarget && (event.shiftKey || !element.localParameterTarget) ? 'double-click' : 'click');
    });
    hit.addEventListener('dblclick', event => {
      stop(event);
      simulateRuntimeAction(element, wrapper, 'double-click');
    });
    wrapper.appendChild(hit);
  }

  function bindRuntimeActionToWrapper(element, wrapper, actionTrigger) {
    if (element.localDoubleClickTarget) {
      let pendingClick;
      // 350ms is a local-preview gesture convention, not a client timing claim.
      wrapper.addEventListener('click', event => {
        event.preventDefault();
        if (consumeSuppressedRuntimeActionClick(element.id)) return;
        clearTimeout(pendingClick);
        if (element.localParameterTarget) pendingClick = setTimeout(() => {
          if (wrapper.isConnected) simulateRuntimeAction(element, wrapper, 'click');
        }, 350);
      });
      wrapper.addEventListener('dblclick', event => {
        event.preventDefault(); clearTimeout(pendingClick);
        if (!consumeSuppressedRuntimeActionClick(element.id)) simulateRuntimeAction(element, wrapper, 'double-click');
      });
      wrapper.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault(); clearTimeout(pendingClick);
        simulateRuntimeAction(element, wrapper, event.shiftKey || !element.localParameterTarget ? 'double-click' : 'click');
      });
      return;
    }
    const invoke = (event, trigger) => {
      if (consumeSuppressedRuntimeActionClick(element.id)) {
        event.preventDefault();
        return;
      }
      event.preventDefault();
      simulateRuntimeAction(element, wrapper, trigger);
    };
    if (actionTrigger === 'double-click') {
      wrapper.addEventListener('dblclick', event => invoke(event, 'double-click'));
    } else {
      wrapper.addEventListener('click', event => invoke(event, 'click'));
    }
    wrapper.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      invoke(event, actionTrigger === 'double-click' ? 'double-click' : 'click');
    });
  }

  function consumeSuppressedRuntimeActionClick(elementId) {
    const suppressed = suppressedRuntimeActionClick;
    if (!suppressed) return false;
    suppressedRuntimeActionClick = null;
    return suppressed.id === elementId && performance.now() <= suppressed.until;
  }

  function closeLocalInputDialog() {
    const dialog = document.querySelector('.local-input-dialog');
    if (dialog) { dialog.close(); dialog.remove(); }
  }

  function openLocalInputDialog(element, wrapper) {
    closeLocalInputDialog();
    const popup = element.localPopupInput, revision = lastPreviewRevision;
    const dialog = document.createElement('dialog');
    dialog.className = 'local-input-dialog';
    dialog.setAttribute('aria-label', popup.title);
    const form = document.createElement('form');form.noValidate = true;
    const heading = document.createElement('h3');heading.textContent = popup.title;
    const label = document.createElement('label');label.textContent = popup.kind === 'integer' ? '整数' : '文字';
    const input = document.createElement('input');input.type = 'text';input.maxLength = 4096;input.autofocus = true;
    input.setAttribute('aria-label',label.textContent);if (popup.kind === 'integer') input.inputMode = 'numeric';
    label.appendChild(input);
    const help = document.createElement('p');help.textContent = '仅本地预览：确认后显示回调页面，不提交游戏服务器。';
    const error = document.createElement('p');error.className = 'local-input-error';error.setAttribute('role','alert');
    const actions = document.createElement('div');actions.className = 'local-input-actions';
    const cancel = document.createElement('button');cancel.type = 'button';cancel.textContent = '取消';cancel.dataset.popupCancel = '';
    const submit = document.createElement('button');submit.type = 'submit';submit.textContent = '确定';
    const dismiss = () => { closeLocalInputDialog(); if (wrapper.isConnected) wrapper.querySelector('.runtime-action-hitarea')?.focus(); };
    cancel.addEventListener('click',dismiss);
    dialog.addEventListener('cancel',event=>{event.preventDefault();dismiss();});
    input.addEventListener('input',()=>{input.removeAttribute('aria-invalid');error.textContent='';});
    form.addEventListener('submit',event=>{
      event.preventDefault();
      if (lastPreviewRevision !== revision || !wrapper.isConnected || !dialog.open) {dismiss();return;}
      if (input.value.length > 4096 || /[\r\n\x00]/.test(input.value) || popup.kind === 'integer' && !/^\d+$/.test(input.value)) {
        error.textContent = popup.kind === 'integer' ? '请输入仅含 0–9 的整数；不接受小数、符号或指数。' : '最多 4096 字符，不能包含换行或空字符。';
        input.setAttribute('aria-invalid','true');input.focus();return;
      }
      const value = input.value;dismiss();
      vscode.postMessage({type:'previewNavigate',elementId:element.id,trigger:'popup-submit',previewRevision:revision,popupValue:value});
    });
    actions.append(cancel,submit);form.append(heading,label,error,help,actions);dialog.append(form);document.body.append(dialog);dialog.showModal();input.focus();
  }

  function simulateRuntimeAction(element, wrapper, trigger) {
    if (model?.previewMode === 'layout') return;
    if (element.executionPreview) return;
    captureVisibleInputValues();
    if (element.localPopupInput && trigger === 'click') {
      openLocalInputDialog(element,wrapper);
      return;
    }
    if (element.localCompletionTarget && trigger === 'completion') {
      runtimeActionStates.set(element.id, {status:'simulated',summary:'本地完成事件；不执行服务器脚本'});
      vscode.postMessage({type:'previewNavigate',elementId:element.id,trigger,previewRevision:lastPreviewRevision});
      return;
    }
    if (element.localControlTarget && trigger === 'change') {
      const value = element.menuPreview ? menuSelections.get(element.id)
        : element.togglePreview ? (toggleStates.get(element.id) === true ? '1' : '0') : String(sliderStates.get(element.id));
      vscode.postMessage({type:'previewNavigate',elementId:element.id,trigger,previewRevision:lastPreviewRevision,controlValue:value});
      return;
    }
    if ((element.localParameterTarget && trigger === 'click') || (element.localDoubleClickTarget && trigger === 'double-click')) {
      const submittedInputs = {};
      const submitAll = (model.engine === 'GOM' && (element.statementId === 'text-link' || element.statementId === 'text-link-params'))
        || ((model.engine === 'GEE' || model.engine === 'GOM') && element.runtimeActionPreview?.submitAllInputs === true);
      const currentInputs = [...document.getElementById('dialogCanvas').querySelectorAll('[data-element-id]')]
        .map(node => ({node, element: model?.pages?.find(page => page.id === currentPageId)?.elements?.find(item => item.id === node.dataset.elementId)}));
      for (const entry of currentInputs) {
        const input = entry.element?.inputPreview;
        const control = entry.node.querySelector('input,textarea');
        if (!input || input.inputId === undefined || !control || (!submitAll && !element.runtimeActionPreview?.submitInputIds?.includes(input.inputId))) continue;
        const error = inputValidationError(input, control.value);
        updateInputValidation(entry.node, control, error);
        if (error) { control.focus(); return; }
        submittedInputs[String(input.inputId)] = control.value;
      }
      vscode.postMessage({ type: 'previewNavigate', elementId: element.id, trigger, previewRevision: lastPreviewRevision, submittedInputs });
      return;
    }
    const preview = element.runtimeActionPreview || {};
    const values = [];
    for (const id of preview.submitInputIds || []) {
      values.push(`${id}=${visibleInputValue(id)}`);
    }
    const link = trigger === 'double-click'
      ? preview.doubleClickLink || preview.link
      : preview.link;
    if (link) values.push(`${link}（仅本地预览，不执行服务器脚本）`);
    if (Array.isArray(preview.parameters) && preview.parameters.length) {
      values.push(`parameters=${preview.parameters.join(',')}（仅展示，不提交 SCRIPTPARAM）`);
    }
    if (preview.reload) values.push('reload=1（仅本地预览，不刷新客户端）');
    if (preview.delay !== undefined) {
      values.push(`delay=${preview.delay}（单位未公开，不启动自动服务器动作）`);
    }
    if (preview.count !== undefined) values.push(`count=${preview.count}（仅展示）`);
    if (values.length === 0) values.push('仅本地预览，不执行服务器动作');
    const state = { status: 'simulated', summary: values.join('；') };
    runtimeActionStates.set(element.id, state);
    wrapper.dataset.runtimeActionStatus = state.status;
    const summary = wrapper.querySelector('.runtime-action-summary');
    if (summary) {
      summary.textContent = state.summary;
      summary.hidden = false;
    }
    // A local scene change is not a server invocation. Parameterised calls need
    // a dedicated call-site state frame and remain summary-only until then.
    if ((trigger === 'click' || trigger === 'double-click') && preview.trigger === trigger && typeof link === 'string'
      && /^@[^()\s<>]+$/u.test(link) && !preview.parameters?.length && !preview.submitInputIds?.length) {
      const targets = (model?.pages || []).filter(page => page.sourceLabel.toLowerCase() === link.toLowerCase());
      if (targets.length === 1) {
        currentPageId = targets[0].id;
        selectedElementId = '';
        renderAll();
      }
    }
  }

  function simulateTypedRuntimeAction(element, wrapper, trigger) {
    if (element.executionPreview) return;
    const preview = element.runtimeActionPreview;
    if (!preview || preview.trigger !== trigger) return;
    if (preview.dynamicFields?.length || preview.invalidFields?.length) return;
    if (trigger === 'completion' && runtimeActionStates.get(element.id)?.status === 'simulated') {
      return;
    }
    simulateRuntimeAction(element, wrapper, trigger);
  }

  function captureVisibleInputValues() {
    for (const control of elements.dialogCanvas.querySelectorAll('.dialog-input-control')) {
      const wrapper = control.closest('[data-element-id]');
      if (!wrapper) continue;
      const current = inputStates.get(wrapper.dataset.elementId)
        || { value: '', touched: false, error: '' };
      current.value = control.value;
      inputStates.set(wrapper.dataset.elementId, current);
    }
  }

  function visibleInputValue(inputId) {
    const control = elements.dialogCanvas.querySelector(
      `.dialog-input-control[data-input-id="${String(inputId)}"]`
    );
    if (control) return control.value;
    for (const scene of model?.scenes || []) {
      const input = (scene.elements || []).find(candidate => (
        candidate.inputPreview?.inputId === inputId
      ));
      if (input && inputStates.has(input.id)) return inputStates.get(input.id).value || '';
    }
    return '';
  }

  function renderDialogModelElement(element, wrapper) {
    const preview = element.modelPreview;
    const bounds = preview.bounds;
    const scale = Number(preview.scale) > 0 ? Number(preview.scale) : 1;
    wrapper.classList.add('dialog-model-preview', `dialog-model-${preview.variant}`);
    wrapper.dataset.modelCoverage = 'partial-simulation';
    wrapper.dataset.modelScale = String(scale);
    if (preview.sex !== undefined) wrapper.dataset.modelSex = String(preview.sex);
    if (preview.hairId !== undefined) wrapper.dataset.modelHairId = String(preview.hairId);
    if (preview.notShowMold !== undefined) {
      wrapper.dataset.modelNotShowMold = String(preview.notShowMold);
    }
    if (preview.notShowHair !== undefined) {
      wrapper.dataset.modelNotShowHair = String(preview.notShowHair);
    }
    if (preview.effectConfigs && Object.keys(preview.effectConfigs).length > 0) {
      wrapper.dataset.modelEffectConfigs = JSON.stringify(preview.effectConfigs);
    }
    if (preview.dynamicFields?.length) {
      wrapper.dataset.modelDynamicFields = preview.dynamicFields.join(',');
    }
    if (preview.invalidFields?.length) {
      wrapper.dataset.modelInvalidFields = preview.invalidFields.join(',');
    }
    let rendered = 0;
    for (const [index, layer] of (preview.layers || []).entries()) {
      const asset = layer.asset;
      if (asset?.status !== 'ready' || !asset.url || !bounds) continue;
      const image = createAssetImage(
        asset,
        `${layer.label} Looks ${layer.looks}`,
        'asset-image dialog-model-layer-image'
      );
      image.dataset.modelRole = layer.role;
      image.dataset.looks = String(layer.looks);
      image.style.left = `${((Number(asset.offsetX) || 0) - bounds.minX) * scale}px`;
      image.style.top = `${((Number(asset.offsetY) || 0) - bounds.minY) * scale}px`;
      image.style.width = `${Math.max(1, (Number(asset.width) || 0) * scale)}px`;
      image.style.height = `${Math.max(1, (Number(asset.height) || 0) * scale)}px`;
      image.style.zIndex = String(index + 1);
      wrapper.appendChild(image);
      rendered++;
    }
    if (rendered === 0) {
      wrapper.appendChild(createElementPlaceholder(
        preview.layers?.length
          ? 'UIModel 部件素材未缓存'
          : 'UIModel 没有可静态确定的部件'
      ));
    }

    const roleLabels = {
      cloth: '衣服', weapon: '武器', head: '头盔',
      cap: '斗笠', shield: '盾牌', veil: '面巾',
    };
    const boundaryParts = [];
    if (preview.hairId !== undefined) {
      boundaryParts.push(`发型ID ${preview.hairId}（素材映射未公开）`);
    }
    if (preview.notShowMold !== undefined) {
      boundaryParts.push(`裸模隐藏=${preview.notShowMold}`);
    }
    if (preview.notShowHair !== undefined) {
      boundaryParts.push(`头发隐藏=${preview.notShowHair}`);
    }
    for (const [role, value] of Object.entries(preview.effectConfigs || {})) {
      boundaryParts.push(`${roleLabels[role] || role}特效 ${value}（素材表与层级未公开）`);
    }
    if (preview.dynamicFields?.length) {
      boundaryParts.push(`动态 ${preview.dynamicFields.join('、')}`);
    }
    if (preview.invalidFields?.length) {
      boundaryParts.push(`无效 ${preview.invalidFields.join('、')}`);
    }
    if (boundaryParts.length === 0) {
      boundaryParts.push('裸模、头发与完整内观动画映射未公开');
    }
    const boundary = document.createElement('div');
    boundary.className = 'dialog-model-boundary';
    boundary.textContent = boundaryParts.join(' · ');
    boundary.title = `Partial simulation：${boundaryParts.join('；')}`;
    wrapper.appendChild(boundary);
  }

  function renderMonsterElement(element, wrapper) {
    const preview = element.monsterPreview;
    wrapper.classList.add(
      'dialog-monster-preview',
      `dialog-monster-${preview.variant}`,
      `dialog-monster-${preview.status}`
    );
    wrapper.dataset.monsterStatus = preview.status;
    if (preview.appr !== undefined) wrapper.dataset.monsterAppr = String(preview.appr);
    if (preview.race !== undefined) wrapper.dataset.monsterRace = String(preview.race);
    const raceImg = preview.raceImg ?? preview.race;
    if (raceImg !== undefined) wrapper.dataset.monsterRaceImg = String(raceImg);
    if (preview.action !== undefined) wrapper.dataset.monsterAction = String(preview.action);
    if (preview.actionName) wrapper.dataset.monsterActionName = preview.actionName;
    if (preview.displayMode !== undefined) {
      wrapper.dataset.monsterDisplayMode = String(preview.displayMode);
    }
    if (preview.direction !== undefined) {
      wrapper.dataset.monsterDirection = String(preview.direction);
    }

    if (element.asset?.status === 'ready' && element.asset.url) {
      wrapper.appendChild(createAssetImage(
        element.asset,
        preview.message,
        'asset-image monster-preview-image'
      ));
      return;
    }

    const monsterPlaceholder = /SmartMonster/i.test(String(preview.message || ''))
      ? 'SmartMonster 怪物名未确定'
      : '怪物素材缺失';
    wrapper.appendChild(createElementPlaceholder(monsterPlaceholder));
  }

  function renderDialogImageElement(element, wrapper) {
    const preview = element.imagePreview;
    wrapper.classList.add('dialog-image-preview', `dialog-image-${preview.variant}`);
    if (preview.opacity !== undefined) wrapper.dataset.imageOpacity = String(preview.opacity);
    if (preview.gray !== undefined) wrapper.dataset.imageGray = String(preview.gray === true);
    if (preview.background === true) wrapper.dataset.imageBackground = 'true';
    if (preview.showPosition !== undefined) {
      wrapper.dataset.imageShowPosition = String(preview.showPosition);
    }
    if (preview.escapeClose !== undefined) {
      wrapper.dataset.imageEscapeClose = String(preview.escapeClose);
    }
    if (preview.movable !== undefined) wrapper.dataset.imageMove = String(preview.movable);
    if (preview.resetPosition !== undefined) wrapper.dataset.imageReset = String(preview.resetPosition);
    if (preview.loadDelay !== undefined) wrapper.dataset.imageLoadDelay = String(preview.loadDelay);
    if (preview.hideMain !== undefined) wrapper.dataset.imageHideMain = String(preview.hideMain);
    if (preview.forbidBagEquip !== undefined) {
      wrapper.dataset.imageForbidBagEquip = String(preview.forbidBagEquip);
    }
    if (preview.bagPosition !== undefined) {
      wrapper.dataset.imageBagPosition = String(preview.bagPosition);
    }
    if (preview.reload !== undefined) wrapper.dataset.imageReload = String(preview.reload);
    if (preview.layerId !== undefined) wrapper.dataset.imageLayerId = String(preview.layerId);
    if (preview.localOnly || preview.runtimeScope === 'local-only') {
      wrapper.dataset.imageRuntimeScope = 'local';
    }
    if (preview.submitIds) wrapper.dataset.imageSubmitIds = preview.submitIds;
    if (preview.link) wrapper.dataset.imageLink = preview.link;
    if (preview.defaultFields?.length) {
      wrapper.dataset.imageDefaultFields = preview.defaultFields.join(',');
    }
    if (preview.dynamicFields?.length) {
      wrapper.dataset.imageDynamicFields = preview.dynamicFields.join(',');
    }
    if (preview.invalidFields?.length) {
      wrapper.dataset.imageInvalidFields = preview.invalidFields.join(',');
    }
    if (preview.scale9) {
      wrapper.dataset.imageScale9 = [
        preview.scale9.left,
        preview.scale9.right,
        preview.scale9.top,
        preview.scale9.bottom,
      ].join(',');
    }
    if (preview.directPathPreview) {
      wrapper.dataset.imageDirectPath = preview.directPathPreview.normalized
        || preview.directPathPreview.raw;
      wrapper.dataset.imageDirectPathStatus = preview.directPathPreview.status;
    }
    const normal = readyDialogAsset(element.asset) ? element.asset : undefined;
    const hover = readyDialogAsset(layerFor(element, 'hover')?.asset)
      ? layerFor(element, 'hover').asset : undefined;
    const pressed = readyDialogAsset(layerFor(element, 'pressed')?.asset)
      ? layerFor(element, 'pressed').asset : undefined;
    const interactive = element.kind === 'button' && hasReadyInteractiveAsset(element);
    if (interactive) {
      renderInteractiveAsset(element, wrapper);
    } else if (normal) {
      if (preview.scale9) {
        wrapper.appendChild(createDialogImageNineSlice(element, preview));
      } else {
        const image = createAssetImage(
          element.asset,
          element.token,
          'asset-image dialog-image-preview-image'
        );
        if (dialogImageUsesTargetSize(element, 'width')) {
          image.style.width = `${Math.max(1, Number(element.width) || 1)}px`;
        }
        if (dialogImageUsesTargetSize(element, 'height')) {
          image.style.height = `${Math.max(1, Number(element.height) || 1)}px`;
        }
        applyDialogImageEffects(image, preview);
        wrapper.appendChild(image);
      }
    } else if (preview.directPathPreview) {
      wrapper.appendChild(createElementPlaceholder(
        preview.directPathPreview.status === 'evidence-blocked'
          ? '图片路径待配置'
          : '图片路径不可用'
      ));
    } else {
      const sourceBlocked = preview.dynamicFields?.length || preview.invalidFields?.length;
      wrapper.appendChild(createElementPlaceholder(
        sourceBlocked
          ? '图片待输入'
          : '图片素材缺失',
        '图片素材缺失'
      ));
    }

    if (preview.variant === 'newui-img-996pc') renderImageRuntimeBoundary(preview, wrapper);
    if (!preview.title?.text) return;
    const title = document.createElement('span');
    title.className = 'animation-title image-title';
    title.textContent = preview.title.text;
    title.style.color = preview.title.color;
    title.dataset.imageTitleColorValue = preview.title.colorValue;
    wrapper.dataset.imageTitleOffsetX = String(preview.title.offsetX);
    wrapper.dataset.imageTitleOffsetY = String(preview.title.offsetY);
    wrapper.dataset.imageTitleColorValue = preview.title.colorValue;
    wrapper.dataset.imageTitleColor = preview.title.color;
    const placeTitle = asset => {
      const imageX = Number(asset?.offsetX) || 0;
      const imageY = Number(asset?.offsetY) || 0;
      title.style.left = `${imageX + Number(preview.title.offsetX || 0)}px`;
      title.style.top = `${imageY + Number(preview.title.offsetY || 0)}px`;
    };
    placeTitle(normal || hover || pressed);
    wrapper.appendChild(title);

    if (interactive) {
      // Keep the documented title offset relative to the currently drawn
      // IMGEX state. These listeners are registered after renderInteractiveAsset,
      // so both image pixels and title position move to the same state.
      wrapper.addEventListener('mouseenter', () => placeTitle(hover || normal));
      wrapper.addEventListener('mouseleave', () => placeTitle(normal));
      wrapper.addEventListener('mousedown', () => placeTitle(pressed || hover || normal));
      wrapper.addEventListener('mouseup', () => placeTitle(hover || normal));
    }
  }

  function renderImageRuntimeBoundary(preview, wrapper) {
    const defaultFields = Array.isArray(preview.defaultFields) ? preview.defaultFields : [];
    const dynamicFields = Array.isArray(preview.dynamicFields) ? preview.dynamicFields : [];
    const invalidFields = Array.isArray(preview.invalidFields) ? preview.invalidFields : [];
    const boundary = document.createElement('div');
    boundary.className = 'image-runtime-boundary';
    const details = [
      '仅本地预览和展示，不执行或控制真实客户端的 ESC、移动、重置、隐藏、背包限制、reload、延迟加载及窗口层动作',
    ];
    if (defaultFields.length) details.push(`默认/未填写字段：${defaultFields.join('、')}`);
    if (dynamicFields.length) {
      details.push(`动态/运行时字段：${dynamicFields.join('、')}，不借用当前值`);
    }
    if (invalidFields.length) details.push(`无效字段：${invalidFields.join('、')}，不钳制或强制转换`);
    if (preview.directPathPreview?.status === 'evidence-blocked') {
      details.push(`Evidence-blocked：直接路径 ${preview.directPathPreview.normalized} 的 public 根目录和加载规则未公开`);
    } else if (preview.directPathPreview) {
      details.push(`Direct-path blocked：拒绝路径穿越或不可信路径 ${preview.directPathPreview.raw}`);
    }
    boundary.textContent = details.join('；');
    wrapper.appendChild(boundary);
  }

  function createDialogImageNineSlice(element, preview) {
    const asset = element.asset;
    const targetWidth = Math.max(1, Number(element.width) || Number(asset.width) || 1);
    const targetHeight = Math.max(1, Number(element.height) || Number(asset.height) || 1);
    const [sourceLeft, sourceRight] = fitSlicePair(
      preview.scale9.left,
      preview.scale9.right,
      Number(asset.width)
    );
    const [sourceTop, sourceBottom] = fitSlicePair(
      preview.scale9.top,
      preview.scale9.bottom,
      Number(asset.height)
    );
    const [targetLeft, targetRight] = fitSlicePair(sourceLeft, sourceRight, targetWidth);
    const [targetTop, targetBottom] = fitSlicePair(sourceTop, sourceBottom, targetHeight);
    const layer = document.createElement('span');
    layer.className = 'dialog-image-nine-slice';
    layer.setAttribute('role', 'img');
    layer.setAttribute('aria-label', asset.archiveLabel || element.token);
    layer.style.left = `${Number(asset.offsetX) || 0}px`;
    layer.style.top = `${Number(asset.offsetY) || 0}px`;
    layer.style.width = `${targetWidth}px`;
    layer.style.height = `${targetHeight}px`;
    layer.style.borderStyle = 'solid';
    layer.style.borderColor = 'transparent';
    layer.style.borderWidth = `${targetTop}px ${targetRight}px ${targetBottom}px ${targetLeft}px`;
    layer.style.borderImageSource = `url(${JSON.stringify(String(asset.url))})`;
    layer.style.borderImageSlice = `${sourceTop} ${sourceRight} ${sourceBottom} ${sourceLeft} fill`;
    layer.style.borderImageWidth = `${targetTop}px ${targetRight}px ${targetBottom}px ${targetLeft}px`;
    layer.style.borderImageRepeat = 'stretch';
    applyDialogImageEffects(layer, preview);
    return layer;
  }

  function fitSlicePair(first, second, maximum) {
    let start = Math.max(0, Number(first) || 0);
    let end = Math.max(0, Number(second) || 0);
    const limit = Number(maximum);
    if (Number.isFinite(limit) && limit >= 0 && start + end > limit && start + end > 0) {
      const ratio = limit / (start + end);
      start *= ratio;
      end *= ratio;
    }
    return [start, end];
  }

  function applyDialogImageEffects(node, preview) {
    if (Number.isFinite(Number(preview.opacity))) {
      node.style.opacity = String(Number(preview.opacity) / 255);
    }
    if (preview.gray === true) node.style.filter = 'grayscale(1)';
  }

  function dialogImageUsesTargetSize(element, axis) {
    const mode = element.sizePreview?.[axis]?.mode;
    return mode === 'explicit' || mode === 'percent';
  }

  function renderImageTextElement(element, wrapper) {
    const preview = element.imageTextPreview;
    wrapper.classList.add('image-text-preview', `image-text-${preview.mode}`);
    if (constantImageTextFallback(element)) {
      const fallback = document.createElement('span');
      fallback.className = 'image-text-value-fallback';
      fallback.dataset.previewValue = String(preview.value);
      fallback.textContent = String(preview.value);
      wrapper.dataset.imageTextFallback = 'constant-plain-text';
      wrapper.appendChild(fallback);
      wrapper.setAttribute('aria-label', `${element.description}；${preview.value}`);
      if (preview.textAtlasVariant) renderTextAtlasBoundary(preview, wrapper);
      // A visible numeric placeholder is neither a glyph nor a timer value.
      return;
    }
    renderImageTextGlyphs(preview, wrapper);
    if (preview.textAtlasVariant) renderTextAtlasBoundary(preview, wrapper);
    wrapper.setAttribute('aria-label', `${element.description}；${preview.value}`);
    if (preview.clientText && model?.engine === '996PC' && preview.textAtlasVariant === 'newui-atlas') {
      wrapper.dataset.clientAtlasPreview = 'true';
      const runNodes = preview.clientText.map(run => {
        const node = document.createElement('span');
        node.style.display = 'none';
        node.setAttribute('aria-hidden', 'true');
        node.textContent = run.text;
        bindClientTextRun(node, run);
        wrapper.appendChild(node);
        return node;
      });
      const refresh = () => {
        const value = runNodes.map(node => node.textContent).join('');
        const resourceFields = new Set(['archive', 'image', 'glyph-width', 'glyph-height']);
        const sheet = preview.assetContract === 'matched'
          && !(preview.dynamicFields || []).some(field => resourceFields.has(field))
          && !(preview.invalidFields || []).some(field => resourceFields.has(field)) ? element.asset : undefined;
        const runtime = { ...preview, value, glyphs: /^\d+$/u.test(value) ? [...value].map(character => ({
          character,
          ...(Number.isSafeInteger(preview.glyphWidth) && preview.glyphWidth > 0
            ? { sourceX: Number(character) * preview.glyphWidth } : {}),
          ...(sheet ? { asset: sheet } : {}),
        })) : [] };
        for (const node of wrapper.querySelectorAll('.image-text-atlas-cell, .image-text-glyph-placeholder, .image-text-value-fallback')) node.remove();
        delete wrapper.dataset.imageTextFallback;
        renderImageTextGlyphs(runtime, wrapper);
        const size = imageTextVisualSize(runtime);
        if (size) for (const axis of ['width', 'height']) {
          if (['default', 'intrinsic'].includes(element.sizePreview?.[axis]?.mode)) wrapper.style[axis] = `${Math.max(1, size[axis])}px`;
        }
        wrapper.setAttribute('aria-label', `${element.description}；${value}`);
      };
      clientAtlasRefreshers.set(wrapper, refresh);
      refresh();
    }
    if (element.countdownPreview) {
      bindCountdownRuntime(element, wrapper, value => {
        const runtimePreview = imageTextPreviewForValue(preview, value);
        for (const node of wrapper.querySelectorAll(
          '.image-text-atlas-cell, .image-text-glyph-image, .image-text-glyph-placeholder, .image-text-value-fallback'
        )) {
          node.remove();
        }
        delete wrapper.dataset.imageTextFallback;
        renderImageTextGlyphs(runtimePreview, wrapper);
        const size = imageTextVisualSize(runtimePreview);
        if (size) {
          wrapper.style.width = `${Math.max(1, size.width)}px`;
          wrapper.style.height = `${Math.max(1, size.height)}px`;
        }
        wrapper.setAttribute('aria-label', `${element.description}；${value}`);
      });
    }
  }

  function renderTextAtlasBoundary(preview, wrapper) {
    const dynamicFields = Array.isArray(preview.dynamicFields) ? preview.dynamicFields : [];
    const invalidFields = Array.isArray(preview.invalidFields) ? preview.invalidFields : [];
    const contract = preview.assetContract || 'unverified';
    const state = dynamicFields.length ? 'dynamic'
      : invalidFields.length ? 'invalid'
        : contract === 'mismatch' ? 'mismatch'
          : contract === 'unavailable' ? 'unavailable'
            : contract === 'blocked' ? 'blocked'
              : contract === 'matched' ? 'matched' : 'static';
    wrapper.dataset.imageTextVariant = preview.textAtlasVariant;
    wrapper.dataset.imageTextState = state;
    wrapper.dataset.imageTextAssetContract = contract;
    if (dynamicFields.length) wrapper.dataset.imageTextDynamicFields = dynamicFields.join(',');
    if (invalidFields.length) wrapper.dataset.imageTextInvalidFields = invalidFields.join(',');

    const boundary = document.createElement('div');
    boundary.className = 'image-text-field-boundary image-text-runtime-boundary';
    if (preview.clientText) {
      const resourceDynamic = dynamicFields.filter(field => field !== 'text');
      const resourceInvalid = invalidFields.filter(field => field !== 'text');
      const reasons = ['TextAtlas 客户端显示值：数字按已验证字形绘制，非 0-9 内容按普通文字预览；不改变服务器变量、坐标或素材序号'];
      if (resourceDynamic.length) reasons.push(`素材字段 ${resourceDynamic.join('、')} 无法确定，不请求猜测素材`);
      if (resourceInvalid.length) reasons.push(`素材字段 ${resourceInvalid.join('、')} 无效，不请求猜测素材`);
      if (preview.assetContractMessage) reasons.push(preview.assetContractMessage);
      boundary.textContent = reasons.join('；');
    } else if (state === 'dynamic') {
      boundary.textContent = `TextAtlas 动态字段 ${dynamicFields.join('、')}：不借用 MOV 当前值，不按表达式长度伪造几何`;
    } else if (state === 'invalid') {
      boundary.textContent = `TextAtlas 无效字段 ${invalidFields.join('、')}：不猜素材，不使用 12/16 像素默认值`;
    } else if (state === 'mismatch') {
      boundary.textContent = `TextAtlas 素材合同不匹配：${preview.assetContractMessage || '整图尺寸与 10 个数字格不一致'}`;
    } else if (state === 'unavailable') {
      boundary.textContent = `TextAtlas 素材不可用：${preview.assetContractMessage || '本地缓存未解析'}`;
    } else if (state === 'blocked') {
      boundary.textContent = `TextAtlas 绘制已阻止：${preview.assetContractMessage || '字段合同不完整'}`;
    } else if (contract === 'matched') {
      boundary.textContent = `TextAtlas 静态素材合同已验证：${preview.assetContractMessage || '按真实素材绘制'}`;
    } else {
      boundary.textContent = 'TextAtlas 静态字段已解析；素材尺寸尚待 Provider 验证';
    }
    wrapper.appendChild(boundary);
  }

  function imageTextPreviewForValue(preview, value) {
    const bank = new Map((preview.glyphBank || []).map(glyph => [glyph.character, glyph]));
    return {
      ...preview,
      value,
      glyphs: [...String(value)].map(character => {
        const glyph = bank.get(character);
        return glyph ? { ...glyph, character } : { character };
      }),
    };
  }

  function renderImageTextGlyphs(preview, wrapper) {
    if (preview.clientText && !/^\d+$/u.test(String(preview.value))) {
      const fallback = document.createElement('span');
      fallback.className = 'image-text-value-fallback';
      fallback.dataset.previewValue = String(preview.value);
      fallback.textContent = String(preview.value);
      wrapper.dataset.imageTextFallback = 'plain-text';
      wrapper.appendChild(fallback);
      return;
    }
    let cursor = 0;
    const firstReadyWidth = (preview.glyphs || []).find(glyph => (
      glyph.asset?.status === 'ready' && Number(glyph.asset.width) > 0
    ))?.asset?.width;
    if (preview.mode === 'atlas') {
      const glyphWidth = Number(preview.glyphWidth);
      const glyphHeight = Number(preview.glyphHeight);
      if (!Number.isSafeInteger(glyphWidth) || glyphWidth <= 0
        || !Number.isSafeInteger(glyphHeight) || glyphHeight <= 0) {
        const value = (preview.glyphs || []).map(glyph => glyph.character).join('')
          || String(preview.value ?? '0');
        const fallback = document.createElement('span');
        fallback.className = 'image-text-value-fallback';
        fallback.dataset.previewValue = value;
        fallback.textContent = value;
        wrapper.dataset.imageTextFallback = 'plain-text';
        wrapper.appendChild(fallback);
        return;
      }
    }
    for (const glyph of preview.glyphs || []) {
      const asset = glyph.asset;
      if (preview.mode === 'atlas') {
        const glyphWidth = Number(preview.glyphWidth);
        const glyphHeight = Number(preview.glyphHeight);
        const sourceX = Number(glyph.sourceX);
        const canCrop = asset?.status === 'ready' && asset.url
          && Number.isSafeInteger(sourceX) && sourceX >= 0
          && Number(asset.width) === glyphWidth * 10
          && Number(asset.height) === glyphHeight
          && sourceX + glyphWidth <= Number(asset.width)
          && preview.assetContract !== 'mismatch'
          && preview.assetContract !== 'blocked';
        if (canCrop) {
          const cell = document.createElement('span');
          cell.className = 'image-text-atlas-cell';
          cell.dataset.character = glyph.character;
          cell.style.left = `${cursor}px`;
          cell.style.top = '0px';
          cell.style.width = `${glyphWidth}px`;
          cell.style.height = `${glyphHeight}px`;
          cell.style.overflow = 'hidden';
          const image = createAssetImage(
            asset,
            glyph.character,
            'asset-image image-text-glyph-image image-text-atlas-sheet'
          );
          image.dataset.character = glyph.character;
          image.style.left = `${(Number(asset.offsetX) || 0) - sourceX}px`;
          image.style.top = `${Number(asset.offsetY) || 0}px`;
          cell.appendChild(image);
          wrapper.appendChild(cell);
        } else {
          const fallback = document.createElement('span');
          fallback.className = 'image-text-glyph-placeholder';
          fallback.dataset.character = glyph.character;
          fallback.textContent = glyph.character;
          fallback.style.left = `${cursor}px`;
          fallback.style.width = `${glyphWidth}px`;
          fallback.style.height = `${glyphHeight}px`;
          wrapper.appendChild(fallback);
        }
        cursor += glyphWidth + Number(preview.gap || 0);
        continue;
      }
      if (preview.textAtlasVariant === 'legacy-individual'
        && !(asset?.status === 'ready' && asset.url && Number(asset.width) > 0 && Number(asset.height) > 0)) {
        break;
      }
      const glyphWidth = Number(asset?.width) || Number(preview.glyphWidth)
        || Number(firstReadyWidth) || 12;
      if (asset?.status === 'ready' && asset.url) {
        const image = createAssetImage(
          asset,
          glyph.character,
          'asset-image image-text-glyph-image'
        );
        image.dataset.character = glyph.character;
        image.style.left = `${cursor + (Number(asset.offsetX) || 0)}px`;
        image.style.top = `${Number(asset.offsetY) || 0}px`;
        wrapper.appendChild(image);
      } else {
        const fallback = document.createElement('span');
        fallback.className = 'image-text-glyph-placeholder';
        fallback.dataset.character = glyph.character;
        fallback.textContent = glyph.character;
        fallback.style.left = `${cursor}px`;
        fallback.style.width = `${glyphWidth}px`;
        wrapper.appendChild(fallback);
      }
      cursor += glyphWidth + Number(preview.gap || 0);
    }
  }

  function renderStyledTextElement(element, wrapper) {
    const preview = element.textPreview;
    const localPreviewValue = localTextPreviewValue(element);
    const label = document.createElement('span');
    label.className = 'element-text styled-text-preview';
    if (preview.gray) wrapper.classList.add('gray');
    if (preview.color) label.style.color = preview.color;
    if (Number.isFinite(Number(preview.fontSize))) {
      label.style.fontSize = `${Number(preview.fontSize)}px`;
    }
    if (preview.fontFamily) {
      label.style.fontFamily = preview.fontFamily;
      label.dataset.fontFamilySource = preview.fontFamily;
    }
    if (preview.bold === true) label.style.fontWeight = '700';
    else if (preview.bold === false) label.style.fontWeight = '400';
    if (Number.isFinite(Number(preview.outlineWidth))) {
      label.style.webkitTextStrokeWidth = `${Math.max(0, Number(preview.outlineWidth))}px`;
    }
    if (preview.outlineColor) label.style.webkitTextStrokeColor = preview.outlineColor;
    label.style.textAlign = preview.align === 'center' ? 'center' : 'left';
    if (preview.align === 'center') label.style.width = '100%';
    const sourceLines = Array.isArray(preview.lines) ? preview.lines : [];
    const templateRun = sourceLines.flat().find(run => run && typeof run === 'object') || {};
    const displayLines = localPreviewValue === null
      ? sourceLines
      : String(localPreviewValue).split(/\r?\n/).map(text => [{ ...templateRun, text, clientValue: undefined }]);
    if (localPreviewValue !== null) {
      wrapper.dataset.localTextPreview = 'true';
    }
    for (const line of displayLines) {
      const lineNode = document.createElement('span');
      lineNode.className = 'styled-text-line';
      for (const run of line || []) {
        const runNode = document.createElement('span');
        runNode.textContent = run.text || '';
        bindClientTextRun(runNode, run, element, wrapper);
        if (run.color) runNode.style.color = run.color;
        const runColorFrames = Array.isArray(run.colorFrames)
          ? run.colorFrames.filter(color => typeof color === 'string' && color) : [];
        const runColorIntervalMs = positiveNumber(run.colorIntervalMs);
        if (runColorFrames.length > 0) {
          let runColorIndex = 0;
          runNode.style.color = runColorFrames[runColorIndex];
          runNode.dataset.textColors = runColorFrames.join(',');
          if (Array.isArray(run.colorValues)) {
            runNode.dataset.textColorValues = run.colorValues.join(',');
          }
          runNode.dataset.textColorIntervalMs = String(runColorIntervalMs || 1000);
          runNode.dataset.textColorIndex = String(runColorIndex);
          if (runColorFrames.length > 1 && runColorIntervalMs) {
            const timer = window.setInterval(() => {
              runColorIndex = (runColorIndex + 1) % runColorFrames.length;
              runNode.style.color = runColorFrames[runColorIndex];
              runNode.dataset.textColorIndex = String(runColorIndex);
            }, runColorIntervalMs);
            animationTimers.push(timer);
          }
        }
        lineNode.appendChild(runNode);
      }
      label.appendChild(lineNode);
    }

    const scrollWidth = positiveNumber(preview.scrollWidth);
    const scrollHeight = positiveNumber(preview.scrollHeight);
    const scrollDirection = Number(preview.scrollDirection);
    const scrollDurationMs = positiveNumber(preview.scrollDurationMs);
    let parent = wrapper;
    if (scrollWidth || scrollHeight) {
      wrapper.classList.add('text-scroll-preview');
      wrapper.style.overflow = 'hidden';
      if (scrollWidth) wrapper.dataset.textScrollWidth = String(scrollWidth);
      if (scrollHeight) wrapper.dataset.textScrollHeight = String(scrollHeight);
      const viewport = document.createElement('span');
      viewport.className = 'text-scroll-viewport';
      viewport.style.width = scrollWidth ? `${scrollWidth}px` : '100%';
      viewport.style.height = scrollHeight ? `${scrollHeight}px` : '100%';
      wrapper.appendChild(viewport);
      parent = viewport;
    }
    if (scrollDirection === 0 || scrollDirection === 1) {
      wrapper.dataset.textScrollDirection = String(scrollDirection);
    }
    if (scrollDurationMs) wrapper.dataset.textScrollDurationMs = String(scrollDurationMs);
    const canScroll = scrollWidth && scrollHeight && scrollDurationMs
      && (scrollDirection === 0 || scrollDirection === 1);
    if (canScroll) {
      label.classList.add('text-scroll-content');
    }

    const colorFrames = Array.isArray(preview.colorFrames)
      ? preview.colorFrames.filter(color => typeof color === 'string' && color) : [];
    const colorIntervalMs = positiveNumber(preview.colorIntervalMs);
    if (colorFrames.length > 1 && colorIntervalMs) {
      let colorIndex = 0;
      label.style.color = colorFrames[colorIndex];
      wrapper.dataset.textColors = colorFrames.join(',');
      if (Array.isArray(preview.colorValues)) {
        wrapper.dataset.textColorValues = preview.colorValues.join(',');
      }
      wrapper.dataset.textColorIntervalMs = String(colorIntervalMs);
      wrapper.dataset.textColorIndex = String(colorIndex);
      // The documented interval is 1s. Starting at the first entry and wrapping
      // in source order makes the otherwise undocumented phase deterministic.
      const timer = window.setInterval(() => {
        colorIndex = (colorIndex + 1) % colorFrames.length;
        label.style.color = colorFrames[colorIndex];
        wrapper.dataset.textColorIndex = String(colorIndex);
      }, colorIntervalMs);
      animationTimers.push(timer);
    }
    parent.appendChild(label);
    if (element.countdownPreview) {
      bindCountdownRuntime(element, wrapper, value => {
        label.textContent = value;
      });
    }
    if (canScroll) {
      startTextScrollPreview(
        label,
        wrapper,
        scrollDirection,
        scrollWidth,
        scrollHeight,
        scrollDurationMs
      );
    }
    renderTextFieldBoundary(preview, wrapper);
  }

  function bindClientTextRun(node, run, element, wrapper) {
    if (!run.clientValue || model?.engine !== '996PC') return;
    const slot = run.clientValue;
    node.dataset.clientInput = slot.inputName;
    if (slot.simplifyNumber) node.dataset.clientSimplify = 'true';
    const clientFlow = element?.coordinateMode === 'flow'
      && (element.statementId === 'flow-text' || /^text-/.test(element.statementId || ''));
    if (element?.kind === 'text' && (clientFlow || (element.sizePreview?.width?.mode === 'default'
      && element.sizePreview?.height?.mode === 'default'))) wrapper.dataset.clientTextPreview = 'true';
    if (slot.sliderElementId && slot.origin === 'local-slider') {
      node.dataset.clientSliderId = slot.sliderElementId;
      const value = sliderStates.get(slot.sliderElementId);
      if (Number.isFinite(value)) node.textContent = clientTextNumber(value, slot.simplifyNumber);
    }
  }

  function refreshClientSliderText(id, value) {
    const wrappers = new Set();
    for (const node of [...elements.dialogCanvas.querySelectorAll('[data-client-slider-id]'),
      ...(dialogTooltip?.querySelectorAll('[data-client-slider-id]') || [])]) {
      if (node.dataset.clientSliderId !== id) continue;
      node.textContent = clientTextNumber(value, node.dataset.clientSimplify === 'true');
      const wrapper = node.closest('[data-element-id]');
      if (wrapper) wrappers.add(wrapper);
    }
    const changed = [];
    for (const wrapper of wrappers) {
      clientAtlasRefreshers.get(wrapper)?.();
      const element = findElement(wrapper.dataset.elementId);
      if (element) changed.push({ element, wrapper });
    }
    if (changed.length) refreshPaintGeometry(changed, currentScene());
  }

  // Same documented units and approximate fractional convention as static Text.
  function clientTextNumber(value, simplify) {
    if (!simplify) return String(value);
    const number = Number(value), absolute = Math.abs(number);
    const divisor = absolute >= 100000000 ? 100000000 : absolute >= 10000 ? 10000 : 0;
    if (!divisor || !Number.isFinite(number)) return String(value);
    const scaled = number / divisor;
    return (Number.isInteger(scaled) ? String(scaled) : scaled.toFixed(2).replace(/\.0+$|(?<=\.[0-9])0+$/g, '')) + (divisor === 100000000 ? '亿' : '万');
  }

  function renderTextFieldBoundary(preview, wrapper) {
    const dynamicFields = Array.isArray(preview.dynamicFields) ? preview.dynamicFields : [];
    const invalidFields = Array.isArray(preview.invalidFields) ? preview.invalidFields : [];
    if (!dynamicFields.length && !invalidFields.length) return;
    wrapper.dataset.textFieldState = dynamicFields.length && invalidFields.length
      ? 'mixed' : dynamicFields.length ? 'dynamic' : 'invalid';
    if (dynamicFields.length) wrapper.dataset.textDynamicFields = dynamicFields.join(',');
    if (invalidFields.length) wrapper.dataset.textInvalidFields = invalidFields.join(',');
    const boundary = document.createElement('div');
    boundary.className = 'text-field-boundary';
    const details = [];
    if (dynamicFields.length) {
      details.push(`动态字段 ${dynamicFields.join('、')} 不借用 MOV 当前值`);
    }
    if (invalidFields.length) {
      details.push(`无效字段 ${invalidFields.join('、')} 不钳制、不转换，也不生成伪造样式`);
    }
    boundary.textContent = details.join('；');
    wrapper.appendChild(boundary);
  }

  function positiveNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : 0;
  }

  function startTextScrollPreview(label, wrapper, direction, width, height, durationMs) {
    const tickMs = 40;
    const contentExtent = direction === 0
      ? Math.max(1, label.offsetWidth) : Math.max(1, label.offsetHeight);
    const viewportExtent = direction === 0 ? width : height;
    const distance = viewportExtent + contentExtent;
    const startTime = performance.now();
    wrapper.dataset.textScrollTickMs = String(tickMs);
    const update = () => {
      const elapsed = Math.max(0, performance.now() - startTime);
      const progress = (elapsed % durationMs) / durationMs;
      const offset = viewportExtent - distance * progress;
      label.style.transform = direction === 0
        ? `translateX(${offset}px)` : `translateY(${offset}px)`;
      wrapper.dataset.textScrollOffset = String(offset);
    };
    // The manual documents direction and total seconds, but not exact endpoints,
    // easing, or repetition. A full linear loop is an explicit preview convention.
    update();
    const timer = window.setInterval(update, tickMs);
    animationTimers.push(timer);
  }

  function bindCountdownRuntime(element, wrapper, renderValue) {
    const preview = element.countdownPreview;
    const blockedDynamic = preview.dynamicFields?.some(field => (
      field === 'seconds' || field === 'repeat' || field === 'format'
    ));
    const blockedInvalid = Boolean(preview.invalidFields?.length);
    const blocked = blockedDynamic ? 'dynamic' : blockedInvalid ? 'invalid' : '';
    wrapper.setAttribute('aria-live', 'polite');
    const boundary = document.createElement('span');
    boundary.className = 'countdown-runtime-boundary';
    boundary.textContent = element.localCompletionTarget
      ? '计时结束后预览本地目标页；不执行服务器脚本'
      : preview.link
      ? `结束标签 ${preview.link} 仅由游戏客户端/服务器触发，Ctrl+F12 不执行`
      : '倒计时仅作本地时间预览，不执行客户端或服务器动作';
    wrapper.appendChild(boundary);
    if (blocked) {
      wrapper.dataset.countdownRunning = 'false';
      wrapper.dataset.countdownBlocked = blocked;
      wrapper.dataset.countdownCurrent = '?';
      wrapper.dataset.countdownCompletedLoops = '0';
      wrapper.dataset.countdownLinkPending = 'false';
      // A dynamic source blocks the timer, not the separately typed display
      // snapshot.  Keep the proven/neutral text visible while leaving all
      // runtime state stopped and unknown.
      renderValue(safeCanvasDisplayText(preview.initialText, '?'));
      return;
    }
    let state = countdownStates.get(element.id);
    if (!state && Number.isFinite(Number(preview.seconds))) {
      state = {
        startedAt: Date.now(),
        initialSeconds: Math.max(0, Math.floor(Number(preview.seconds))),
        repeatCount: preview.repeatCount,
      };
      countdownStates.set(element.id, state);
    }
    if (!state) {
      wrapper.dataset.countdownRunning = 'false';
      wrapper.dataset.countdownBlocked = 'invalid';
      wrapper.dataset.countdownCurrent = '?';
      renderValue('?');
      return;
    }
    wrapper.dataset.countdownBlocked = 'none';
    let timer = 0;
    const update = () => {
      const snapshot = countdownRuntimeSnapshot(state, Date.now());
      const text = formatCountdownRuntimeText(snapshot.current, preview.format);
      wrapper.dataset.countdownCurrent = String(snapshot.current);
      wrapper.dataset.countdownRunning = String(snapshot.running);
      wrapper.dataset.countdownCompletedLoops = String(snapshot.completedLoops);
      wrapper.dataset.countdownLinkPending = String(snapshot.ended && Boolean(preview.link));
      wrapper.dataset.countdownCycle = String(snapshot.cycle);
      renderValue(text);
      if (snapshot.ended) simulateTypedRuntimeAction(element, wrapper, 'completion');
      if (snapshot.ended && timer) {
        window.clearInterval(timer);
        animationTimers = animationTimers.filter(value => value !== timer);
        timer = 0;
      }
    };
    update();
    if (wrapper.dataset.countdownRunning === 'true') {
      timer = window.setInterval(update, 100);
      animationTimers.push(timer);
    }
  }

  function countdownRuntimeSnapshot(state, now) {
    const seconds = Math.max(0, Math.floor(Number(state.initialSeconds) || 0));
    const repeatValue = state.repeatCount;
    const infinite = Number(repeatValue) === 0;
    const repeatLimit = infinite ? Number.POSITIVE_INFINITY
      : Math.max(1, Math.floor(Number(repeatValue) || 1));
    if (seconds === 0) {
      return {
        current: 0,
        running: false,
        ended: !infinite,
        completedLoops: infinite ? 0 : repeatLimit,
        cycle: 0,
      };
    }
    const durationMs = seconds * 1000;
    const elapsed = Math.max(0, Number(now) - Number(state.startedAt));
    const completedLoops = Math.floor(elapsed / durationMs);
    if (!infinite && completedLoops >= repeatLimit) {
      return {
        current: 0,
        running: false,
        ended: true,
        completedLoops: repeatLimit,
        cycle: Math.max(0, repeatLimit - 1),
      };
    }
    const elapsedInCycle = elapsed - completedLoops * durationMs;
    return {
      current: Math.max(0, seconds - Math.floor(elapsedInCycle / 1000)),
      running: true,
      ended: false,
      completedLoops,
      cycle: completedLoops,
    };
  }

  function formatCountdownRuntimeText(value, format) {
    const seconds = Math.max(0, Math.floor(Number(value) || 0));
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor(seconds % 86400 / 3600);
    const totalHours = Math.floor(seconds / 3600);
    const minutes = Math.floor(seconds % 3600 / 60);
    const remainingSeconds = seconds % 60;
    const pad = part => String(part).padStart(2, '0');
    if (format === 'legacy-fixed') {
      return `${pad(totalHours)}:${pad(minutes)}:${pad(remainingSeconds)}`;
    }
    if (format === 'legacy-compact') {
      if (totalHours > 0) return `${pad(totalHours)}:${pad(minutes)}:${pad(remainingSeconds)}`;
      if (minutes > 0) return `${pad(minutes)}:${pad(remainingSeconds)}`;
      return String(remainingSeconds);
    }
    if (format === 'seconds') return String(seconds);
    if (format === 'pc-smart') {
      return days > 0
        ? `${days}天${pad(hours)}时${pad(minutes)}分`
        : `${pad(totalHours)}:${pad(minutes)}:${pad(remainingSeconds)}`;
    }
    if (format === 'pc-dhms') {
      return `${days}天${hours}时${minutes}分${remainingSeconds}秒`;
    }
    return `${seconds}秒`;
  }

  function renderToggleElement(element, wrapper) {
    const preview = element.togglePreview;
    const stateDynamic = !element.localControlState && preview.dynamicFields?.includes('checked');
    const stateInvalid = preview.invalidFields?.includes('checked');
    const stateKnown = !stateDynamic && !stateInvalid && toggleStates.has(element.id);
    const selected = layerFor(element, 'selected')?.asset;
    wrapper.classList.add('toggle-preview');
    const runtimeValue = document.createElement('span');
    runtimeValue.className = 'toggle-runtime-value';
    wrapper.appendChild(runtimeValue);
    const hit = document.createElement('button');
    hit.type = 'button';
    hit.className = 'toggle-hitarea';
    hit.setAttribute('role', 'checkbox');
    hit.dataset.toggleVariable = preview.variableName || '';
    hit.dataset.toggleInteractive = String(stateKnown);
    hit.setAttribute('aria-disabled', String(!stateKnown));
    const paint = () => {
      for (const old of wrapper.querySelectorAll('.toggle-asset-image, .toggle-state-placeholder')) {
        old.remove();
      }
      const checked = stateKnown ? toggleStates.get(element.id) === true : undefined;
      const state = checked === undefined ? 'unknown' : checked ? 'checked' : 'unchecked';
      const value = checked === undefined ? 'unknown' : checked ? '1' : '0';
      hit.dataset.toggleState = state;
      hit.dataset.toggleValue = value;
      hit.setAttribute('aria-checked', checked === undefined ? 'mixed' : String(checked));
      wrapper.classList.toggle('checked', checked === true);
      wrapper.classList.toggle('unchecked', checked === false);
      wrapper.classList.toggle('unknown', checked === undefined);
      const asset = checked === true ? selected : checked === false ? element.asset : undefined;
      let visual;
      if (asset?.status === 'ready' && asset.url) {
        visual = createAssetImage(
          asset,
          checked ? '复选框已选中' : '复选框未选中',
          'asset-image toggle-asset-image'
        );
      } else {
        visual = createElementPlaceholder(
          checked === undefined
            ? '复选框默认状态未知'
            : asset ? '复选框素材缺失' : (checked ? '复选框已选中' : '复选框未选中')
        );
        visual.classList.add('toggle-state-placeholder');
      }
      wrapper.insertBefore(visual, runtimeValue);
      runtimeValue.textContent = preview.variableName
        ? `${preview.variableName}=${value}（仅本地预览，不提交服务器）`
        : `${value}（仅本地预览，不提交服务器变量）`;
    };
    hit.addEventListener('mousedown', event => {
      event.preventDefault();
      event.stopPropagation();
    });
    hit.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      selectElement(element.id);
      if (!stateKnown) return;
      toggleStates.set(element.id, !(toggleStates.get(element.id) === true));
      paint();
      if (element.localControlTarget) simulateRuntimeAction(element, wrapper, 'change');
    });
    const dragHandle = element.editable ? document.createElement('span') : undefined;
    if (dragHandle) {
      dragHandle.className = 'toggle-drag-handle';
      dragHandle.tabIndex = 0;
      dragHandle.setAttribute('role', 'button');
      dragHandle.setAttribute('aria-label', '选择并拖动复选框；方向键微调坐标');
      dragHandle.title = '拖动复选框；选中后可用方向键微调坐标';
      dragHandle.addEventListener('focus', () => selectElement(element.id, false));
    }
    wrapper.append(hit, ...(dragHandle ? [dragHandle] : []));
    paint();
  }

  function renderMenuElement(element, wrapper) {
    const preview = element.menuPreview;
    const renderMenuLabel = (node, sourceValue) => {
      const index = preview.items.indexOf(sourceValue);
      const runs = index >= 0 ? preview.clientDisplay?.items[index]
        : sourceValue === preview.selected ? preview.clientDisplay?.selected : undefined;
      if (!runs || model?.engine !== '996PC') { node.textContent = sourceValue; return; }
      for (const run of runs) {
        const span = document.createElement('span');
        span.textContent = run.text;
        bindClientTextRun(span, run);
        node.appendChild(span);
      }
    };
    const background = element.asset;
    const selected = layerFor(element, 'selected')?.asset;
    const arrow = layerFor(element, 'arrow')?.asset;
    const listBackground = layerFor(element, 'list-background')?.asset;
    const menuAssets = new Map([
      ['img', background],
      ['arrowimg', arrow],
      ['selectimg', selected],
      ['listimg', listBackground],
    ]);
    const menuAssetLabels = new Map([
      ['img', '菜单底图 img'],
      ['arrowimg', '箭头 arrowimg'],
      ['selectimg', '选中图 selectimg'],
      ['listimg', '列表底图 listimg'],
    ]);
    const menuAssetDiagnostics = new Map(
      (preview.assetDiagnostics || []).map(diagnostic => [diagnostic.field, diagnostic])
    );
    const expanded = expandedMenuIds.has(element.id) && (preview.items || []).length > 0;
    const runtimeSelected = menuSelections.get(element.id)
      ?? preview.selected ?? preview.items?.[0] ?? '请选择';
    wrapper.classList.add('menu-preview', preview.direction === 1 ? 'menu-up' : 'menu-down');
    wrapper.classList.toggle('menu-expanded', expanded);
    wrapper.dataset.menuItems = (preview.items || []).join('#');
    wrapper.dataset.menuItemHeight = String(preview.itemHeight);
    if (preview.maxHeight !== undefined) wrapper.dataset.menuMaxHeight = String(preview.maxHeight);
    wrapper.dataset.menuExpanded = String(expanded);
    wrapper.dataset.menuId = preview.menuId || '';
    wrapper.dataset.menuLink = preview.link || '';
    wrapper.dataset.menuSelected = runtimeSelected;
    wrapper.dataset.menuSelectionScope = 'local';

    for (const [index, field] of ['img', 'arrowimg', 'selectimg', 'listimg'].entries()) {
      const diagnostic = menuAssetDiagnostics.get(field);
      const sourceStatus = diagnostic?.sourceStatus || diagnostic?.status || 'invalid';
      const status = diagnostic?.status || sourceStatus || 'invalid';
      const suffix = `${field.charAt(0).toUpperCase()}${field.slice(1)}`;
      wrapper.dataset[`menu${suffix}Status`] = status;
      wrapper.dataset[`menu${suffix}SourceStatus`] = sourceStatus;
      wrapper.classList.add(`menu-${field}-${status}`);

      const boundary = document.createElement('span');
      boundary.className = `menu-resource-boundary menu-resource-${status}`;
      boundary.dataset.field = field;
      boundary.dataset.status = status;
      boundary.dataset.sourceStatus = sourceStatus;
      boundary.style.top = `calc(100% + ${34 + index * 16}px)`;
      const label = menuAssetLabels.get(field) || field;
      const assetReady = menuAssets.get(field)?.status === 'ready' && menuAssets.get(field)?.url;
      const explanation = status === 'default'
        ? `空值默认素材${assetReady ? '已解析并绘制' : '等待本地素材解析'}`
        : status === 'static'
          ? `显式静态素材${assetReady ? '已解析并绘制' : '等待本地素材解析'}`
          : status === 'dynamic'
            ? '运行时动态，未借用 MOV 当前值，也未冒充空值默认'
            : status === 'invalid'
              ? '显式无效，已阻止素材请求，未用空值默认替代'
              : status === 'missing'
                ? '引用合法，但本地缓存或素材环境缺失'
                : '未知素材状态，已安全阻止绘制';
      boundary.textContent = `${label}：${diagnostic?.message || explanation}`;
      wrapper.appendChild(boundary);
    }

    if (background?.status === 'ready' && background.url) {
      wrapper.appendChild(createAssetImage(
        background,
        '菜单底图',
        'asset-image menu-background-image'
      ));
    } else {
      wrapper.classList.add('menu-css-fallback');
    }
    if (selected?.status === 'ready' && selected.url) {
      wrapper.appendChild(createAssetImage(
        selected,
        '菜单选中项',
        'asset-image menu-selected-image'
      ));
    }
    if (arrow?.status === 'ready' && arrow.url) {
      const arrowImage = createAssetImage(arrow, '菜单箭头', 'asset-image menu-arrow-image');
      arrowImage.style.left = 'auto';
      arrowImage.style.right = '4px';
      arrowImage.style.top = '50%';
      arrowImage.style.transform = 'translateY(-50%)';
      wrapper.appendChild(arrowImage);
    }

    const shell = document.createElement('span');
    shell.className = 'menu-shell';
    shell.title = `菜单共 ${(preview.items || []).length} 项`;
    const value = document.createElement('span');
    value.className = 'menu-selected-value';
    renderMenuLabel(value, runtimeSelected);
    if (preview.selectedColor || preview.fontColor) {
      value.style.color = preview.selectedColor || preview.fontColor;
    }
    shell.appendChild(value);
    if (!(arrow?.status === 'ready' && arrow.url)) {
      const fallbackArrow = document.createElement('span');
      fallbackArrow.className = 'menu-fallback-arrow';
      fallbackArrow.textContent = preview.direction === 1 ? '▲' : '▼';
      if (preview.fontColor) fallbackArrow.style.color = preview.fontColor;
      shell.appendChild(fallbackArrow);
    }
    wrapper.appendChild(shell);

    const runtimeValue = document.createElement('span');
    runtimeValue.className = 'menu-runtime-value';
    runtimeValue.textContent = preview.menuId
      ? `${preview.menuId}=${runtimeSelected}（仅本地预览，不提交服务器）`
      : `${runtimeSelected}（仅本地预览，不提交服务器变量）`;
    wrapper.appendChild(runtimeValue);
    if (preview.link) {
      const boundary = document.createElement('span');
      boundary.className = 'menu-action-boundary';
      boundary.textContent = `${preview.link} 仅展示，Ctrl+F12 不执行服务器脚本`;
      wrapper.appendChild(boundary);
    }

    if (expanded) {
      const itemHeight = Math.max(1, Number(preview.itemHeight) || 30);
      const contentHeight = itemHeight * preview.items.length;
      const rawMaxHeight = Number(preview.maxHeight);
      const viewportHeight = Number.isFinite(rawMaxHeight) && rawMaxHeight > 0
        ? Math.min(contentHeight, rawMaxHeight)
        : contentHeight;
      const optionList = document.createElement('span');
      optionList.className = 'menu-option-list';
      optionList.setAttribute('role', 'listbox');
      optionList.setAttribute('aria-label', '菜单选项');
      optionList.style.height = `${viewportHeight}px`;
      optionList.dataset.itemHeight = String(itemHeight);
      optionList.dataset.contentHeight = String(contentHeight);
      optionList.dataset.viewportHeight = String(viewportHeight);
      optionList.addEventListener('mousedown', event => event.stopPropagation());
      optionList.addEventListener('click', event => event.stopPropagation());

      if (listBackground?.status === 'ready' && listBackground.url) {
        const listImage = createAssetImage(
          listBackground,
          '菜单列表底图',
          'asset-image menu-list-background-image'
        );
        listImage.style.width = '100%';
        listImage.style.height = `${Math.max(viewportHeight, 1)}px`;
        listImage.style.objectFit = 'fill';
        optionList.appendChild(listImage);
      } else {
        optionList.classList.add('menu-list-css-fallback');
      }

      const optionScroll = document.createElement('span');
      optionScroll.className = 'menu-option-scroll';
      optionScroll.style.overflowY = contentHeight > viewportHeight ? 'auto' : 'hidden';
      const optionContent = document.createElement('span');
      optionContent.className = 'menu-option-content';
      optionContent.style.height = `${contentHeight}px`;
      for (const item of preview.items) {
        const option = document.createElement('span');
        const isSelected = item === runtimeSelected;
        option.className = `menu-option${isSelected ? ' selected' : ''}`;
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', String(isSelected));
        option.tabIndex = 0;
        option.style.height = `${itemHeight}px`;
        option.style.minHeight = `${itemHeight}px`;
        if (isSelected ? preview.selectedColor : preview.fontColor) {
          option.style.color = isSelected ? preview.selectedColor : preview.fontColor;
        }
        if (isSelected && selected?.status === 'ready' && selected.url) {
          const selectedImage = createAssetImage(
            selected,
            '菜单选中项',
            'asset-image menu-list-selected-image'
          );
          selectedImage.style.width = '100%';
          selectedImage.style.height = `${itemHeight}px`;
          selectedImage.style.objectFit = 'fill';
          option.appendChild(selectedImage);
        }
        const label = document.createElement('span');
        label.className = 'menu-option-label';
        renderMenuLabel(label, item);
        option.appendChild(label);
        option.addEventListener('mousedown', event => {
          event.preventDefault();
          event.stopPropagation();
        });
        option.addEventListener('click', event => {
          event.preventDefault();
          event.stopPropagation();
          menuSelections.set(element.id, item);
          expandedMenuIds.delete(element.id);
          selectedElementId = element.id;
          if (element.localControlTarget) simulateRuntimeAction(element, wrapper, 'change');
          renderScene();
          renderInspector();
        });
        option.addEventListener('keydown', event => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          option.click();
        });
        optionContent.appendChild(option);
      }
      optionScroll.appendChild(optionContent);
      optionList.appendChild(optionScroll);
      wrapper.appendChild(optionList);
    }

    const toggle = document.createElement('button');
    toggle.className = 'menu-toggle-hitarea';
    toggle.type = 'button';
    toggle.setAttribute('aria-label', expanded ? '收起菜单选项' : '展开菜单选项');
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.disabled = (preview.items || []).length === 0;
    toggle.addEventListener('mousedown', event => {
      event.preventDefault();
      event.stopPropagation();
    });
    toggle.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      if (expandedMenuIds.has(element.id)) expandedMenuIds.delete(element.id);
      else expandedMenuIds.add(element.id);
      selectedElementId = element.id;
      renderScene();
      renderInspector();
    });
    wrapper.appendChild(toggle);
  }

  function renderAnimationElement(element, wrapper) {
    const preview = element.animationPreview || {};
    const frames = Array.isArray(element.animationFrames) && element.animationFrames.length > 0
      ? element.animationFrames
      : element.asset ? [element.asset] : [];
    const readyCount = frames.filter(frame => frame?.status === 'ready' && frame.url).length;
    const blankCount = frames.filter(frame => frame?.blank === true).length;
    const missingCount = Math.max(0, frames.length - readyCount - blankCount);
    const scale = Number(preview.scale) > 0 ? Number(preview.scale) : 1;
    const useOffsets = preview.offsetPolicy === 'asset'
      || (preview.offsetPolicy === 'switch' && Number(preview.repairMode) === 1);
    const minX = Number(preview.bounds?.minX) || 0;
    const minY = Number(preview.bounds?.minY) || 0;
    const finiteRepeats = Number(preview.repeatCount) > 0
      ? Math.floor(Number(preview.repeatCount)) : 0;
    const interval = Math.max(16, Number(preview.previewIntervalMs) || 100);
    const state = animationStates.get(element.id) || {
      elapsed: 0, frameIndex: 0, completedLoops: 0, status: 'ready',
    };
    animationStates.set(element.id, state);

    wrapper.dataset.animationVariant = preview.variant || 'unknown';
    wrapper.dataset.animationFrameCount = String(Number(preview.frameCount) || frames.length);
    wrapper.dataset.animationSlotCount = String(frames.length);
    wrapper.dataset.animationReadyCount = String(readyCount);
    wrapper.dataset.animationBlankCount = String(blankCount);
    wrapper.dataset.animationMissingCount = String(missingCount);
    wrapper.dataset.animationRepeat = String(finiteRepeats);
    wrapper.dataset.animationCompletedLoops = String(Number(state.completedLoops) || 0);
    wrapper.dataset.animationIntervalMs = String(Number(preview.intervalMs) || 0);
    wrapper.dataset.animationPreviewIntervalMs = String(interval);
    wrapper.dataset.animationOffsetPolicy = preview.offsetPolicy || 'unknown';
    wrapper.dataset.animationScale = String(scale);
    wrapper.dataset.animationCompletion = preview.finiteCompletion || 'unknown';
    if (preview.drawMode !== undefined) {
      wrapper.dataset.animationDrawMode = String(preview.drawMode);
      wrapper.classList.add(`animation-draw-mode-${preview.drawMode}`);
    }
    if (preview.repairMode !== undefined) {
      wrapper.dataset.animationRepairMode = String(preview.repairMode);
    }
    if (preview.repairModeEvidence) {
      wrapper.dataset.animationRepairEvidence = preview.repairModeEvidence;
    }
    if (preview.finishHide !== undefined) {
      wrapper.dataset.animationFinishHide = String(preview.finishHide);
    }
    if (preview.finishFrame !== undefined) {
      wrapper.dataset.animationFinishFrame = String(preview.finishFrame);
      wrapper.dataset.animationFinishFrameIndexBasis = preview.finishFrameIndexBasis || 'unknown';
    }
    if (preview.finishPolicyConflict) wrapper.dataset.animationFinishPolicyConflict = 'true';
    if (preview.slowCount !== undefined) {
      wrapper.dataset.animationSlowCount = String(preview.slowCount);
    }
    if (preview.link) wrapper.dataset.animationLink = preview.link;
    if (preview.caption) wrapper.dataset.animationCaption = preview.caption;
    if (preview.submitIds) wrapper.dataset.animationSubmitIds = preview.submitIds;
    if (preview.unverifiedFields?.length) {
      wrapper.dataset.animationUnverifiedFields = preview.unverifiedFields.join(',');
    }

    const firstReady = frames.find(frame => frame?.status === 'ready' && frame.url);
    const image = firstReady
      ? createAssetImage(firstReady, element.token, 'asset-image animation-frame-image')
      : document.createElement('img');
    image.className = 'asset-image animation-frame-image';
    image.draggable = false;
    const missing = createElementPlaceholder('动画帧素材缺失');
    missing.classList.add('animation-frame-missing');
    missing.hidden = true;
    wrapper.append(image, missing);
    let titleNode = null;
    if (preview.title?.text) {
      titleNode = document.createElement('span');
      titleNode.className = 'animation-title';
      titleNode.textContent = preview.title.text;
      titleNode.style.color = preview.title.color;
      titleNode.dataset.animationTitleColorValue = preview.title.colorValue;
      wrapper.dataset.animationTitleOffsetX = String(preview.title.offsetX);
      wrapper.dataset.animationTitleOffsetY = String(preview.title.offsetY);
      wrapper.dataset.animationTitleColor = preview.title.color;
      wrapper.appendChild(titleNode);
    }

    const applyFrame = frameIndex => {
      const index = Math.max(0, Math.min(frames.length - 1, Number(frameIndex) || 0));
      const frame = frames[index];
      state.frameIndex = index;
      wrapper.dataset.animationCurrentFrame = String(index);
      wrapper.dataset.animationCompletedLoops = String(Number(state.completedLoops) || 0);
      wrapper.classList.remove('animation-complete-hidden');
      if (titleNode) titleNode.hidden = !readyDialogAsset(frame);
      if (frame?.status === 'ready' && frame.url) {
        const offsetX = useOffsets ? Number(frame.offsetX) || 0 : 0;
        const offsetY = useOffsets ? Number(frame.offsetY) || 0 : 0;
        image.src = frame.url;
        image.alt = frame.archiveLabel || element.token;
        image.hidden = false;
        missing.hidden = true;
        image.style.left = `${(offsetX - minX) * scale}px`;
        image.style.top = `${(offsetY - minY) * scale}px`;
        if (Number(frame.width) > 0) image.style.width = `${Number(frame.width) * scale}px`;
        if (Number(frame.height) > 0) image.style.height = `${Number(frame.height) * scale}px`;
        if (titleNode) {
          titleNode.style.left = `${(offsetX - minX + Number(preview.title.offsetX || 0)) * scale}px`;
          titleNode.style.top = `${(offsetY - minY + Number(preview.title.offsetY || 0)) * scale}px`;
        }
        wrapper.dataset.animationFrameStatus = 'ready';
        wrapper.dataset.animationFrameOffsetX = String(offsetX);
        wrapper.dataset.animationFrameOffsetY = String(offsetY);
      } else {
        image.hidden = true;
        missing.hidden = frame?.blank === true;
        missing.textContent = missing.hidden ? '' : frame?.message || `动画第 ${index + 1} 帧素材缺失`;
        wrapper.dataset.animationFrameStatus = missing.hidden ? 'blank' : frame?.status || 'missing';
        delete wrapper.dataset.animationFrameOffsetX;
        delete wrapper.dataset.animationFrameOffsetY;
      }
    };
    const complete = () => {
      const hide = preview.finiteCompletion === 'hide'
        || (preview.finiteCompletion === 'frames-policy'
          && preview.finishHide === true
          && preview.finishPolicyConflict !== true);
      state.status = hide ? 'complete-hidden' : 'complete-hold';
      wrapper.dataset.animationStatus = state.status;
      if (hide) {
        image.hidden = true;
        missing.hidden = true;
        if (titleNode) titleNode.hidden = true;
        wrapper.classList.add('animation-complete-hidden');
      }
    };
    if (frames.length === 0) {
      image.hidden = true;
      missing.hidden = false;
      wrapper.dataset.animationStatus = 'missing';
      wrapper.dataset.animationCurrentFrame = '0';
      return;
    }
    if (preview.staticFirstFrameOnly) {
      state.status = 'static-first-frame';
      wrapper.dataset.animationStatus = state.status;
      applyFrame(0);
      return;
    }
    if (frames.length === 1 && finiteRepeats === 0) {
      state.status = 'static-single-frame';
      wrapper.dataset.animationStatus = state.status;
      applyFrame(0);
      return;
    }
    playbackTracks.set(element.id, {
      state, frames, interval, finiteRepeats, firstIndex: element.assetRef?.imageIndex,
      paint(index) {
        state.status = 'playing';
        wrapper.dataset.animationStatus = state.status;
        applyFrame(index);
      },
      complete,
    });
  }

  // One monotonic clock per visible scene. Only tracks at their next boundary
  // repaint. Pausing and finite completion leave no outstanding frame timer.
  function advancePlayback() {
    const now = performance.now();
    const delta = playback.paused ? 0 : Math.max(0, now - playback.lastTime) * playback.rate;
    for (const track of playbackTracks.values()) {
      if (!track.finished) track.state.elapsed += delta;
    }
    playback.lastTime = now;
  }

  function schedulePlayback() {
    window.clearTimeout(playback.timer);
    playback.lastTime = performance.now();
    let next = Infinity;
    for (const track of playbackTracks.values()) {
      const { state, frames, interval, finiteRepeats } = track;
      const tick = Math.floor(state.elapsed / interval);
      const complete = !playback.loop && finiteRepeats && tick >= frames.length * finiteRepeats;
      const index = complete ? frames.length - 1 : tick % frames.length;
      state.completedLoops = complete ? finiteRepeats : Math.floor(tick / frames.length);
      state.frameIndex = index;
      if (track.tick !== tick || track.finished !== Boolean(complete)) {
        track.tick = tick;
        track.finished = Boolean(complete);
        track.paint(index);
        if (complete) track.complete();
      }
      if (!complete) next = Math.min(next, (tick + 1) * interval - state.elapsed);
    }
    if (!playback.paused && Number.isFinite(next)) {
      playback.timer = window.setTimeout(() => {
        advancePlayback();
        schedulePlayback();
      }, Math.max(1, Math.ceil(next / playback.rate)));
    }
    refreshPlaybackUI();
  }

  function selectedTrack() {
    return playbackTracks.get(selectedElementId) || playbackTracks.values().next().value;
  }

  function playbackInfo() {
    const track = selectedTrack();
    const slot = track?.state.frameIndex ?? 0;
    const asset = track?.frames[slot];
    return {
      paused: playback.paused || (Boolean(track) && [...playbackTracks.values()].every(item => item.finished)),
      rate: playback.rate, loop: playback.loop, frame: track ? slot + 1 : 0, count: track?.frames.length || 0,
      index: Number.isFinite(track?.firstIndex) ? track.firstIndex + slot : undefined,
      archiveLabel: asset?.archiveLabel, offsetX: asset?.offsetX, offsetY: asset?.offsetY,
      status: asset?.blank ? 'blank' : asset?.status,
    };
  }

  function setPlayback(action, value) {
    advancePlayback();
    const track = selectedTrack();
    if (action === 'toggle') action = playbackInfo().paused ? 'play' : 'pause';
    if (action === 'play' || action === 'pause') {
      playback.paused = action === 'pause';
      if (!playback.paused) {
        for (const item of playbackTracks.values()) if (item.finished) item.state.elapsed = 0;
      }
    } else if (action === 'rate' && Number(value) > 0) {
      playback.rate = Math.min(8, Math.max(.1, Number(value)));
    } else if (action === 'loop') {
      playback.loop = value === undefined ? !playback.loop : Boolean(value);
    } else if (action === 'reset') {
      for (const item of playbackTracks.values()) item.state.elapsed = 0;
    } else if (track && ['previous', 'next', 'frame'].includes(action)) {
      playback.paused = true;
      const count = track.frames.length;
      const index = action === 'frame'
        ? Math.min(count - 1, Math.max(0, (Math.trunc(Number(value)) || 1) - 1))
        : (track.state.frameIndex + count + (action === 'next' ? 1 : -1)) % count;
      track.state.elapsed = index * track.interval;
    }
    schedulePlayback();
  }

  function resetPlaybackClock() {
    Object.assign(playback, { paused: false, rate: 1, loop: false });
  }

  function clearAnimationTimers() {
    window.clearTimeout(playback.timer);
    advancePlayback();
    playbackTracks.clear();
    for (const timer of animationTimers) window.clearInterval(timer);
    animationTimers = [];
  }

  function renderInteractiveAsset(element, wrapper) {
    const rawNormal = element.asset;
    const rawHover = layerFor(element, 'hover')?.asset;
    const rawPressed = layerFor(element, 'pressed')?.asset;
    const normal = readyDialogAsset(rawNormal) ? rawNormal : undefined;
    const hover = readyDialogAsset(rawHover) ? rawHover : undefined;
    const pressed = readyDialogAsset(rawPressed) ? rawPressed : undefined;
    const fallback = normal || hover || pressed;
    const fallbackState = normal ? 'normal' : hover ? 'hover' : 'pressed';
    const image = createAssetImage(fallback, element.token, 'asset-image interactive-asset-image');
    wrapper.dataset.interactiveFallbackState = fallbackState;
    wrapper.dataset.interactiveNormalReady = String(Boolean(normal));
    const normalPlaceholder = normal ? undefined : createElementPlaceholder('正常态素材缺失');
    if (normalPlaceholder) normalPlaceholder.classList.add('interactive-normal-placeholder');
    const show = (asset, state) => {
      const current = readyDialogAsset(asset) ? asset : undefined;
      if (!current) {
        image.hidden = true;
        if (normalPlaceholder) normalPlaceholder.hidden = false;
        wrapper.dataset.interactiveState = 'normal-missing';
        return;
      }
      image.hidden = false;
      if (normalPlaceholder) normalPlaceholder.hidden = true;
      image.src = current.url;
      image.alt = current.archiveLabel || element.token;
      image.style.left = `${current.offsetX || 0}px`;
      image.style.top = `${current.offsetY || 0}px`;
      wrapper.dataset.interactiveState = state;
    };
    wrapper.appendChild(image);
    if (normalPlaceholder) wrapper.appendChild(normalPlaceholder);
    show(normal, 'normal');
    wrapper.addEventListener('mouseenter', () => show(hover || normal, hover ? 'hover' : 'normal'));
    wrapper.addEventListener('mouseleave', () => show(normal, 'normal'));
    wrapper.addEventListener('mousedown', () => show(pressed || hover || normal, pressed ? 'pressed' : hover ? 'hover' : 'normal'));
    wrapper.addEventListener('mouseup', () => show(hover || normal, hover ? 'hover' : 'normal'));
  }

  function readyDialogAsset(asset) {
    return Boolean(asset?.status === 'ready' && asset.url);
  }

  function renderAssetStateDiagnostics(element, wrapper) {
    const diagnostics = Array.isArray(element.assetStateDiagnostics)
      ? element.assetStateDiagnostics : [];
    if (!diagnostics.length) return;
    wrapper.classList.add('asset-state-aware');
    const boundary = document.createElement('div');
    boundary.className = 'asset-state-boundary';
    boundary.setAttribute('aria-label', '状态素材诊断');
    for (const diagnostic of diagnostics) {
      const role = String(diagnostic.role || 'unknown');
      const status = String(diagnostic.status || 'missing');
      wrapper.setAttribute(`data-asset-state-${role}`, status);
      const line = document.createElement('div');
      line.className = `asset-state-diagnostic asset-state-${status}`;
      line.dataset.assetStateRole = role;
      line.dataset.assetStateStatus = status;
      const reference = diagnostic.assetRef;
      const source = reference
        ? `${reference.willIndex !== undefined ? `WIL ${reference.willIndex}` : reference.archiveName || reference.archiveRole || '?'} / ${reference.imageIndex}`
        : '';
      const detail = status === 'static'
        ? `静态 ${source}`
        : status === 'dynamic'
          ? '动态，不借用 MOV 当前值'
          : status === 'invalid'
            ? '无效，不推测素材'
            : '缺失，不使用 imageIndex=0 默认补图';
      line.textContent = `${role}=${status}（${detail}）`;
      boundary.appendChild(line);
    }
    wrapper.appendChild(boundary);
  }

  function hasReadyInteractiveAsset(element) {
    return readyDialogAsset(element.asset)
      || readyDialogAsset(layerFor(element, 'hover')?.asset)
      || readyDialogAsset(layerFor(element, 'pressed')?.asset);
  }

  function renderAddButtonPreview(element, wrapper) {
    const preview = element.addButtonPreview || {};
    wrapper.classList.add('addbutton-action-preview');
    wrapper.dataset.addbuttonCommand = preview.command || '';
    wrapper.dataset.addbuttonEngine = preview.engine || '';
    wrapper.dataset.addbuttonStatus = preview.status || 'partial-simulation';
    wrapper.dataset.addbuttonLocalOnly = String(preview.localOnly !== false);
    if (preview.triggerId !== undefined) {
      wrapper.dataset.addbuttonTriggerId = String(preview.triggerId);
    }
    if (preview.movable !== undefined) {
      wrapper.dataset.addbuttonMovable = String(Boolean(preview.movable));
    }
    if (preview.groupId !== undefined) {
      wrapper.dataset.addbuttonGroupId = String(preview.groupId);
    }
    if (preview.createPosition !== undefined) {
      wrapper.dataset.addbuttonCreatePosition = String(preview.createPosition);
    }
    if (preview.alignment !== undefined) {
      wrapper.dataset.addbuttonAlignment = String(preview.alignment);
      const anchor = ['左上', '右上', '左下', '右下', '上中', '下中', '左中', '右中', '居中'][preview.alignment];
      wrapper.title = [wrapper.title, '相对' + anchor + '偏移，实际父窗口大小由客户端决定'].filter(Boolean).join('；');
    }
    if (preview.topmost) wrapper.style.zIndex = '10';
    if (preview.createPositionLabel) {
      wrapper.dataset.addbuttonCreatePositionLabel = preview.createPositionLabel;
    }
    if (Array.isArray(preview.dynamicFields) && preview.dynamicFields.length) {
      wrapper.dataset.addbuttonDynamicFields = preview.dynamicFields.join(',');
    }
    if (Array.isArray(preview.invalidFields) && preview.invalidFields.length) {
      wrapper.dataset.addbuttonInvalidFields = preview.invalidFields.join(',');
    }

    if (preview.status === 'evidence-blocked') {
      const evidence = document.createElement('div');
      evidence.className = 'addbutton-evidence-boundary';
      evidence.textContent = element.warning
        || '[Evidence-blocked] ADDBUTTONEX 方言/版本未消歧，不能套用其他引擎语法或素材';
      wrapper.appendChild(evidence);
    } else {
      renderAddButtonEffects(element, wrapper, preview.effects || []);
    }

    const deleteActions = Array.isArray(preview.deleteActions) ? preview.deleteActions : [];
    if (deleteActions.length) {
      const lifecycle = document.createElement('div');
      lifecycle.className = 'addbutton-lifecycle-boundary';
      lifecycle.dataset.addbuttonDeleteCount = String(deleteActions.length);
      lifecycle.textContent = deleteActions.map(action => {
        const id = action.buttonId === undefined ? '<dynamic>' : action.buttonId;
        const scope = action.scope === 'all-users'
          ? '全服 / all-users'
          : action.scope === 'self'
            ? '自己 / self'
            : action.scopeDynamic
              ? '动态范围'
              : '无效范围';
        return `DELBUTTON ${id} · ${scope}`;
      }).join('；') + '；仅本地展示生命周期，不执行真实客户端删除';
      wrapper.appendChild(lifecycle);
    }
  }

  function renderAddButtonEffects(element, wrapper, effects) {
    if (!Array.isArray(effects) || effects.length === 0) return;
    const layers = new Map();
    for (const effect of effects) {
      const state = effect.state || effect.role;
      if (!['normal', 'hover', 'pressed'].includes(state)) continue;
      const layer = document.createElement('div');
      layer.className = 'addbutton-effect-layer';
      layer.dataset.addbuttonEffectState = state;
      if (effect.frameCount !== undefined) {
        layer.dataset.addbuttonEffectFrameCount = String(effect.frameCount);
      }
      if (effect.frameIntervalMs !== undefined) {
        layer.dataset.addbuttonEffectInterval = String(effect.frameIntervalMs);
      }
      if (effect.drawMode !== undefined) {
        layer.dataset.addbuttonEffectDrawMode = String(effect.drawMode);
      }
      if (effect.offsetX !== undefined) {
        layer.dataset.addbuttonEffectOffsetX = String(effect.offsetX);
        layer.style.left = `${Number(effect.offsetX) || 0}px`;
      }
      if (effect.offsetY !== undefined) {
        layer.dataset.addbuttonEffectOffsetY = String(effect.offsetY);
        layer.style.top = `${Number(effect.offsetY) || 0}px`;
      }
      const frames = Array.isArray(effect.frames)
        ? effect.frames
        : Array.isArray(effect.animationFrames) ? effect.animationFrames : [];
      const firstReady = frames.find(readyDialogAsset);
      if (firstReady) {
        const image = createAssetImage(
          firstReady,
          `${element.token} ${state} 特效`,
          'asset-image addbutton-effect-image'
        );
        layer.appendChild(image);
        let frameIndex = 0;
        const showFrame = () => {
          const frame = frames[frameIndex % Math.max(1, frames.length)];
          frameIndex++;
          if (!readyDialogAsset(frame)) {
            image.hidden = true;
            layer.dataset.addbuttonEffectFrameStatus = 'missing';
            return;
          }
          image.hidden = false;
          image.src = frame.url;
          image.alt = frame.archiveLabel || `${element.token} ${state} 特效`;
          image.style.left = `${frame.offsetX || 0}px`;
          image.style.top = `${frame.offsetY || 0}px`;
          layer.dataset.addbuttonEffectFrameStatus = 'ready';
          layer.dataset.addbuttonEffectFrameIndex = String((frameIndex - 1) % frames.length);
        };
        showFrame();
        const interval = Math.max(16, Number(effect.frameIntervalMs) || 100);
        if (frames.length > 1) {
          const timer = window.setInterval(showFrame, interval);
          animationTimers.push(timer);
        }
      } else {
        const placeholder = createElementPlaceholder(`${state} 特效素材未解析`);
        placeholder.classList.add('addbutton-effect-placeholder');
        layer.appendChild(placeholder);
      }
      wrapper.appendChild(layer);
      layers.set(state, layer);
    }

    const showState = state => {
      const hideNormal = effects.find(item => item.state === 'normal')?.hideNormalWhenActive;
      const resolved = layers.has(state) ? state : hideNormal === true ? undefined : 'normal';
      wrapper.dataset.addbuttonEffectState = resolved || '';
      for (const [candidate, layer] of layers) {
        layer.hidden = candidate !== resolved && !(candidate === 'normal' && hideNormal === false);
      }
    };
    showState('normal');
    wrapper.addEventListener('mouseenter', () => showState('hover'));
    wrapper.addEventListener('mouseleave', () => showState('normal'));
    wrapper.addEventListener('mousedown', () => showState('pressed'));
    wrapper.addEventListener('mouseup', () => showState('hover'));
  }

  function renderTextButton(element, wrapper) {
    const preview = element.textPreview;
    wrapper.classList.add('button-preview');
    wrapper.dataset.buttonWidthMode = element.sizePreview?.width?.mode || 'unknown';
    wrapper.dataset.buttonHeightMode = element.sizePreview?.height?.mode || 'unknown';
    if (dialogControlUsesDeclaredSize(element, 'width')
      || dialogControlUsesDeclaredSize(element, 'height')) {
      // The manual defines width/height but does not publish an image-stretch algorithm.
      // Ctrl+F12 therefore keeps the declared hit box and clips source pixels at its edge.
      wrapper.dataset.buttonSizePolicy = 'declared-viewport-source-pixels';
    }
    if (preview.gray) wrapper.classList.add('gray');
    if (hasReadyInteractiveAsset(element)) {
      renderInteractiveAsset(element, wrapper);
    } else {
      wrapper.appendChild(createElementPlaceholder('按钮素材缺失'));
    }

    const caption = document.createElement('span');
    caption.className = 'button-caption';
    const style = element.addButtonPreview?.titleStyle;
    if (style) {
      Object.assign(caption.style, {
        left: style.x + 'px', top: style.y + 'px', right: 'auto', bottom: 'auto',
        fontSize: style.size + 'px', fontFamily: style.font, color: style.color || '',
        backgroundColor: style.background || '', fontWeight: style.style & 1 ? 'bold' : 'normal',
        fontStyle: style.style & 2 ? 'italic' : 'normal',
        textDecoration: [style.style & 4 ? 'underline' : '', style.style & 8 ? 'line-through' : ''].join(' ').trim(),
      });
    }
    if (preview.color) caption.style.color = preview.color;
    if (Number.isFinite(Number(preview.fontSize))) {
      caption.style.fontSize = `${Number(preview.fontSize)}px`;
    }
    if (Number.isFinite(Number(preview.outlineWidth))) {
      caption.style.webkitTextStrokeWidth = `${Math.max(0, Number(preview.outlineWidth))}px`;
    }
    if (preview.outlineColor) caption.style.webkitTextStrokeColor = preview.outlineColor;
    caption.style.textAlign = preview.align === 'left' ? 'left' : 'center';
    for (const line of preview.lines || []) {
      const lineNode = document.createElement('span');
      lineNode.className = 'button-caption-line';
      for (const run of line || []) {
        const runNode = document.createElement('span');
        runNode.textContent = run.text || '';
        bindClientTextRun(runNode, run, element, wrapper);
        if (run.color) runNode.style.color = run.color;
        lineNode.appendChild(runNode);
      }
      caption.appendChild(lineNode);
    }
    wrapper.appendChild(caption);
    renderTextFieldBoundary(preview, wrapper);
  }

  function attachDialogTooltip(wrapper, preview) {
    if (!preview) return;
    wrapper.addEventListener('mouseenter', event => showDialogTooltip(event, preview));
    wrapper.addEventListener('mousemove', event => positionDialogTooltip(event, preview));
    wrapper.addEventListener('mouseleave', hideDialogTooltip);
    wrapper.addEventListener('mousedown', hideDialogTooltip);
  }

  function ensureDialogTooltip() {
    if (dialogTooltip) return dialogTooltip;
    dialogTooltip = document.createElement('div');
    dialogTooltip.className = 'dialog-tooltip hidden';
    dialogTooltip.setAttribute('role', 'tooltip');
    document.body.appendChild(dialogTooltip);
    return dialogTooltip;
  }

  function showDialogTooltip(event, preview) {
    const tooltip = ensureDialogTooltip();
    tooltip.textContent = '';
    tooltip.dataset.tooltipKind = preview.kind || 'text';
    tooltip.classList.toggle('item-tooltip', preview.kind === 'item');
    if (preview.kind === 'item') {
      const heading = document.createElement('strong');
      heading.textContent = '物品属性提示';
      tooltip.appendChild(heading);
      if ((preview.lines || []).length > 0) {
        appendDialogTooltipLines(tooltip, preview.lines);
      } else {
        const detail = document.createElement('span');
        detail.textContent = `IDX ${preview.itemIndex ?? '?'} · 模式 ${preview.itemMode ?? '?'}`;
        tooltip.appendChild(detail);
      }
    } else {
      appendDialogTooltipLines(tooltip, preview.lines || []);
    }
    tooltip.classList.remove('hidden');
    positionDialogTooltip(event, preview);
  }

  function appendDialogTooltipLines(tooltip, lines) {
    for (const line of lines || []) {
      const row = document.createElement('div');
      row.className = 'dialog-tooltip-line';
      if (!line.length) row.appendChild(document.createTextNode('\u00a0'));
      for (const run of line) {
        const span = document.createElement('span');
        span.textContent = run.text || '';
        if (run.color) span.style.color = run.color;
        bindClientTextRun(span, run);
        row.appendChild(span);
      }
      tooltip.appendChild(row);
    }
  }

  function positionDialogTooltip(event, preview) {
    if (!dialogTooltip || dialogTooltip.classList.contains('hidden')) return;
    const margin = 8;
    const offsetX = 12 + (Number(preview.offsetX) || 0);
    const offsetY = 12 + (Number(preview.offsetY) || 0);
    let left = Number(event.clientX) + offsetX;
    let top = Number(event.clientY) + offsetY;
    const rect = dialogTooltip.getBoundingClientRect();
    if (left + rect.width > window.innerWidth - margin) {
      left = Math.max(margin, Number(event.clientX) - rect.width - offsetX);
    }
    if (top + rect.height > window.innerHeight - margin) {
      top = Math.max(margin, Number(event.clientY) - rect.height - offsetY);
    }
    dialogTooltip.style.left = `${Math.round(left)}px`;
    dialogTooltip.style.top = `${Math.round(top)}px`;
  }

  function hideDialogTooltip() {
    if (!dialogTooltip) return;
    dialogTooltip.classList.add('hidden');
  }

  function elementVisualSize(element) {
    if (element.itemPreview && !element.costItemPreview) {
      if (element.itemPreview.paintProfile === 'gee-itemshow') {
        const frame = geeItemShowFrame(element);
        const item = layerFor(element, 'item')?.asset;
        const surface = frame || (item?.status === 'ready' ? item : undefined);
        return {
          width: Number(surface?.width) || Number(element.width) || 40,
          height: Number(surface?.height) || Number(element.height) || 40,
        };
      }
      const scale = Number(element.itemPreview.scale) > 0
        ? Number(element.itemPreview.scale) : 1;
      const frameAsset = layerFor(element, 'background')?.asset;
      const itemAsset = layerFor(element, 'item')?.asset;
      const intrinsicWidth = Math.max(
        Number(frameAsset?.width) || 0,
        Number(itemAsset?.width) || 0
      ) * scale;
      const intrinsicHeight = Math.max(
        Number(frameAsset?.height) || 0,
        Number(itemAsset?.height) || 0
      ) * scale;
      const widthMode = element.sizePreview?.width?.mode;
      const heightMode = element.sizePreview?.height?.mode;
      const useDeclaredWidth = element.itemPreview.align === 'custom-width'
        || ['explicit', 'percent', 'derived'].includes(widthMode);
      const useDeclaredHeight = ['explicit', 'percent', 'derived'].includes(heightMode);
      return {
        width: Math.max(1, useDeclaredWidth
          ? Number(element.width) || intrinsicWidth || 40
          : intrinsicWidth || Number(element.width) || 40),
        height: Math.max(1, useDeclaredHeight
          ? Number(element.height) || intrinsicHeight || 40
          : intrinsicHeight || Number(element.height) || 40),
      };
    }
    const animationBounds = element.animationPreview?.bounds;
    const previews = (element.imageTextPreview
      ? []
      : element.costItemPreview
      ? []
      : element.itemPreview
      ? [element.asset, layerFor(element, 'background')?.asset]
      : element.menuPreview
      ? [element.asset]
      : [element.asset, ...(element.assetLayers || []).map(layer => layer.asset)])
      .filter(Boolean);
    let width = Math.max(8, Number(element.width) || 0);
    let height = Math.max(8, Number(element.height) || 0);
    if (animationBounds) {
      width = Math.max(width, Number(animationBounds.width) || 0);
      height = Math.max(height, Number(animationBounds.height) || 0);
    }
    const lockImageWidth = ((element.imagePreview || element.menuPreview)
      && dialogImageUsesTargetSize(element, 'width'))
      || (element.kind === 'button' && dialogControlUsesDeclaredSize(element, 'width'));
    const lockImageHeight = ((element.imagePreview || element.menuPreview)
      && dialogImageUsesTargetSize(element, 'height'))
      || (element.kind === 'button' && dialogControlUsesDeclaredSize(element, 'height'));
    const itemScale = element.itemPreview && Number(element.itemPreview.scale) > 0
      ? Number(element.itemPreview.scale) : 1;
    for (const preview of previews) {
      if (!lockImageWidth) width = Math.max(width, (Number(preview.width) || 0) * itemScale);
      if (!lockImageHeight) height = Math.max(height, (Number(preview.height) || 0) * itemScale);
    }
    if (element.itemPreview && !element.costItemPreview) {
      const itemAsset = layerFor(element, 'item')?.asset;
      width = Math.max(width, (Number(itemAsset?.width) || 0) * itemScale);
      height = Math.max(height, (Number(itemAsset?.height) || 0) * itemScale);
    }
    const imageTextSize = constantImageTextFallback(element)
      ? { width: Math.max(12, dialogTextPixelWidth(element.imageTextPreview.value, 14)), height: 20 }
      : imageTextVisualSize(element.imageTextPreview);
    if (imageTextSize) {
      width = Math.max(width, imageTextSize.width);
      height = Math.max(height, imageTextSize.height);
    }
    if (element.modelPreview?.bounds) {
      width = Math.max(width, Number(element.modelPreview.bounds.width) || 0);
      height = Math.max(height, Number(element.modelPreview.bounds.height) || 0);
    }
    const costItemSize = costItemVisualSize(element);
    if (costItemSize) {
      width = Math.max(width, costItemSize.width);
      height = Math.max(height, costItemSize.height);
    }
    return { width: width || 72, height: height || 32 };
  }

  function dialogControlUsesDeclaredSize(element, axis) {
    const mode = element.sizePreview?.[axis]?.mode;
    return mode === 'explicit' || mode === 'percent';
  }

  function costItemVisualSize(element) {
    const preview = element.costItemPreview;
    if (!preview) return null;
    const fontSize = Number(preview.fontSize) > 0 ? Number(preview.fontSize) : 12;
    const scale = Number(preview.itemScale) > 0 ? Number(preview.itemScale) : 1;
    const icon = costItemIconMetrics(element, scale);
    return {
      width: Math.ceil(dialogTextPixelWidth(preview.title, fontSize)
        + icon.width
        + dialogTextPixelWidth(`/${preview.quantityText}`, fontSize)
        + 8),
      height: Math.max(Math.ceil(fontSize * 1.2), icon.height),
    };
  }

  function costItemIconMetrics(element, scale) {
    const itemAsset = layerFor(element, 'item')?.asset;
    const ready = itemAsset?.status === 'ready';
    const imageWidth = (ready && Number(itemAsset.width) > 0 ? Number(itemAsset.width) : 32) * scale;
    const imageHeight = (ready && Number(itemAsset.height) > 0 ? Number(itemAsset.height) : 32) * scale;
    const offsetX = ready ? (Number(itemAsset.offsetX) || 0) * scale : 0;
    const offsetY = ready ? (Number(itemAsset.offsetY) || 0) * scale : 0;
    const minX = Math.min(0, offsetX);
    const minY = Math.min(0, offsetY);
    const maxX = Math.max(0, offsetX + imageWidth);
    const maxY = Math.max(0, offsetY + imageHeight);
    return {
      imageWidth,
      imageHeight,
      offsetX,
      offsetY,
      imageLeft: offsetX - minX,
      imageTop: offsetY - minY,
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY),
    };
  }

  function dialogTextPixelWidth(value, fontSize) {
    let baseWidth = 0;
    for (const character of String(value || '')) {
      if (character === '\t') baseWidth += 24;
      else if (character.charCodeAt(0) <= 0xff) baseWidth += 6;
      else baseWidth += 12;
    }
    return baseWidth * fontSize / 12;
  }

  function offsetImageBox(element) {
    return (element.statementId === 'img-relative' || element.statementId === 'img-absolute')
      && element.kind === 'image' && !element.imagePreview && readyDialogAsset(element.asset);
  }

  function elementCanvasBox(element, position, visualSize) {
    const size = visualSize || elementVisualSize(element);
    if (offsetImageBox(element)) {
      return {
        x: position.x + (Number(element.asset.offsetX) || 0),
        y: position.y + (Number(element.asset.offsetY) || 0),
        width: Number(element.asset.width) || size.width,
        height: Number(element.asset.height) || size.height,
      };
    }
    const preview = element.modelPreview;
    const animationPreview = element.animationPreview;
    const bounds = preview?.bounds || animationPreview?.bounds;
    if (!bounds) {
      return {
        x: position.x,
        y: position.y,
        width: Math.max(8, size.width),
        height: Math.max(8, size.height),
      };
    }
    const scale = Number((preview || animationPreview).scale) > 0
      ? Number((preview || animationPreview).scale) : 1;
    return {
      x: position.x + (Number(bounds.minX) || 0) * scale,
      y: position.y + (Number(bounds.minY) || 0) * scale,
      width: Math.max(8, size.width),
      height: Math.max(8, size.height),
    };
  }

  function applyListViewportClip(element, wrapper, canvasBox, scene) {
    const lists = listViewAncestors(element);
    if (!lists.length) return;
    // Canvas elements are DOM siblings, so CSS does not inherit their logical
    // parents' clipping. Intersect every list, including scrolled outer lists.
    let viewportLeft = -Infinity, viewportTop = -Infinity;
    let viewportRight = Infinity, viewportBottom = Infinity;
    for (const list of lists) {
      const position = sceneElementVisualPosition(list, scene);
      viewportLeft = Math.max(viewportLeft, position.x);
      viewportTop = Math.max(viewportTop, position.y);
      viewportRight = Math.min(viewportRight, position.x + Math.max(1, Number(list.width) || 1));
      viewportBottom = Math.min(viewportBottom, position.y + Math.max(1, Number(list.height) || 1));
    }
    const top = Math.max(0, viewportTop - canvasBox.y);
    const left = Math.max(0, viewportLeft - canvasBox.x);
    const right = Math.max(0, canvasBox.x + canvasBox.width - viewportRight);
    const bottom = Math.max(0, canvasBox.y + canvasBox.height - viewportBottom);
    const visibleWidth = canvasBox.width - left - right;
    const visibleHeight = canvasBox.height - top - bottom;
    const outside = visibleWidth <= 0 || visibleHeight <= 0;
    const partial = !outside && (top > 0 || right > 0 || bottom > 0 || left > 0);
    wrapper.dataset.listViewportId = lists[0].id;
    wrapper.dataset.listClip = outside ? 'outside' : partial ? 'partial' : 'inside';
    wrapper.dataset.listClipTop = String(roundListClip(top));
    wrapper.dataset.listClipRight = String(roundListClip(right));
    wrapper.dataset.listClipBottom = String(roundListClip(bottom));
    wrapper.dataset.listClipLeft = String(roundListClip(left));
    if (outside) {
      wrapper.style.clipPath = 'inset(100%)';
    } else if (partial) {
      wrapper.style.clipPath = `inset(${roundListClip(top)}px ${roundListClip(right)}px ${roundListClip(bottom)}px ${roundListClip(left)}px)`;
    } else {
      wrapper.style.clipPath = '';
    }
  }

  function listViewAncestors(element) {
    const lists = [];
    const visited = new Set();
    let parentId = element.parentElementId;
    while (parentId && !visited.has(parentId)) {
      visited.add(parentId);
      const parent = findElement(parentId);
      if (!parent) break;
      if (parent.containerPreview?.variant === 'list') lists.push(parent);
      parentId = parent.parentElementId;
    }
    return lists;
  }

  function roundListClip(value) {
    return Math.round((Number(value) || 0) * 100) / 100;
  }

  function constantImageTextFallback(element) {
    return Boolean(element.imageTextPreview && element.displayValueSources?.some(source =>
      source.field === 'constant.imageText.value' && source.status === 'runtime-placeholder'));
  }

  function imageTextVisualSize(preview) {
    if (!preview || !Array.isArray(preview.glyphs) || preview.glyphs.length === 0) return null;
    if (preview.mode === 'atlas') {
      const glyphWidth = Number(preview.glyphWidth);
      const glyphHeight = Number(preview.glyphHeight);
      if (!Number.isSafeInteger(glyphWidth) || glyphWidth <= 0
        || !Number.isSafeInteger(glyphHeight) || glyphHeight <= 0) return null;
      return {
        width: Math.max(1, glyphWidth * preview.glyphs.length
          + Number(preview.gap || 0) * Math.max(0, preview.glyphs.length - 1)),
        height: glyphHeight,
      };
    }
    if (preview.textAtlasVariant === 'legacy-individual') {
      const widths = preview.glyphs.map(glyph => Number(glyph.asset?.width));
      const heights = preview.glyphs.map(glyph => Number(glyph.asset?.height));
      if (widths.some(value => !Number.isFinite(value) || value <= 0)
        || heights.some(value => !Number.isFinite(value) || value <= 0)) return null;
      return {
        width: Math.max(1, widths.reduce((total, value) => total + value, 0)
          + Number(preview.gap || 0) * Math.max(0, preview.glyphs.length - 1)),
        height: Math.max(...heights),
      };
    }
    const readyWidths = preview.glyphs.map(glyph => Number(glyph.asset?.width) || 0);
    const fallbackWidth = Number(preview.glyphWidth)
      || readyWidths.find(value => value > 0) || 12;
    const width = readyWidths.reduce((total, value) => total + (value || fallbackWidth), 0)
      + Number(preview.gap || 0) * Math.max(0, preview.glyphs.length - 1);
    const height = Math.max(
      Number(preview.glyphHeight) || 0,
      ...preview.glyphs.map(glyph => Number(glyph.asset?.height) || 0),
      16
    );
    return { width: Math.max(1, width), height };
  }

  function createAssetImage(asset, fallbackLabel, className = 'asset-image') {
    const image = document.createElement('img');
    image.className = className;
    image.src = asset.url;
    image.alt = asset.archiveLabel || fallbackLabel;
    image.draggable = false;
    image.style.left = `${asset.offsetX || 0}px`;
    image.style.top = `${asset.offsetY || 0}px`;
    return image;
  }

  function genericElementPlaceholderText(element) {
    if (element?.imagePreview) return '图片素材缺失';
    if (element?.kind === 'image'
      || /(?:^|[-_])(?:img|image|picture)(?:$|[-_])/i.test(String(element?.statementId || ''))
      || /IMG|IMAGE|PICTURE/i.test(String(element?.token || ''))) {
      return /<\$|\$STR\s*\(/i.test(String(element?.raw || ''))
        ? '图片未确定'
        : '图片素材缺失';
    }
    if (element?.modelPreview) return '模型';
    if (element?.monsterPreview) return '怪物';
    if (element?.itemPreview) return '物品';
    if (element?.animationPreview) return '动画';
    if (element?.progressPreview) return '进度条';
    if (element?.kind === 'button') return '按钮';
    const token = String(element?.token || '').trim();
    return token && !/<\$|\$STR\s*\(/i.test(token) ? token : '控件';
  }

  function createElementPlaceholder(text, fallback = '控件预览') {
    const placeholder = document.createElement('div');
    placeholder.className = 'element-placeholder';
    placeholder.textContent = safeCanvasDisplayText(text, fallback);
    return placeholder;
  }

  function safeCanvasDisplayText(value, fallback) {
    const candidate = String(value ?? '').trim();
    return candidate && !/<\$|\$STR\s*\(/i.test(candidate)
      ? candidate
      : fallback;
  }

  function layerFor(element, role) {
    return (element.assetLayers || []).find(layer => layer.role === role) || null;
  }

  function renderCostItemElement(element, wrapper) {
    const preview = element.costItemPreview;
    const item = layerFor(element, 'item');
    const scale = Number(preview.itemScale) > 0 ? Number(preview.itemScale) : 1;
    const fontSize = Number(preview.fontSize) > 0 ? Number(preview.fontSize) : 12;
    const iconMetrics = costItemIconMetrics(element, scale);
    wrapper.classList.add('cost-item-preview');
    wrapper.dataset.costItemScale = String(scale);
    wrapper.dataset.costItemTitleSource = preview.titleUsesClientDefault ? 'client-default' : 'explicit';

    const shell = document.createElement('span');
    shell.className = 'cost-item-shell';
    const title = document.createElement('span');
    title.className = `cost-item-title${preview.titleUsesClientDefault ? ' client-default' : ''}`;
    title.textContent = preview.title;
    title.style.fontSize = `${fontSize}px`;
    if (preview.titleColor) title.style.color = preview.titleColor;
    shell.appendChild(title);

    const icon = document.createElement('span');
    icon.className = 'cost-item-icon';
    icon.dataset.assetOffsetX = String(iconMetrics.offsetX);
    icon.dataset.assetOffsetY = String(iconMetrics.offsetY);
    icon.style.width = `${iconMetrics.width}px`;
    icon.style.height = `${iconMetrics.height}px`;
    if (item?.asset?.status === 'ready' && item.asset.url) {
      const image = createAssetImage(
        item.asset,
        element.itemPreview?.label || '货币物品',
        'asset-image cost-item-image'
      );
      image.style.width = `${iconMetrics.imageWidth}px`;
      image.style.height = `${iconMetrics.imageHeight}px`;
      image.style.left = `${iconMetrics.imageLeft}px`;
      image.style.top = `${iconMetrics.imageTop}px`;
      icon.appendChild(image);
    } else {
      const placeholder = document.createElement('span');
      placeholder.className = 'cost-item-icon-placeholder';
      placeholder.textContent = '物品';
      placeholder.title = '物品素材缺失';
      icon.appendChild(placeholder);
    }
    shell.appendChild(icon);

    const quantity = document.createElement('span');
    quantity.className = 'cost-item-quantity';
    quantity.textContent = `/${preview.quantityText}`;
    quantity.style.fontSize = `${fontSize}px`;
    if (preview.quantityColor) quantity.style.color = preview.quantityColor;
    shell.appendChild(quantity);
    wrapper.appendChild(shell);
  }

  function geeItemShowFrame(element) {
    const frame = layerFor(element, 'background')?.asset;
    return frame?.status === 'ready' && Number(frame.width) > 4 && Number(frame.height) > 4
      ? frame : undefined;
  }

  function renderItemElement(element, wrapper, size) {
    wrapper.classList.add('layered-item');
    const geeItemShow = element.itemPreview.paintProfile === 'gee-itemshow';
    const frame = geeItemShow
      ? (geeItemShowFrame(element) ? layerFor(element, 'background') : undefined)
      : layerFor(element, 'background');
    const item = layerFor(element, 'item');
    const preview = element.itemPreview;
    // GXX draws framed ITEMSHOW layers through the button's visible rect;
    // oversized sprites are clipped by that rect while unframed previews keep
    // their intrinsic surface.  Keep this local CSS contract separate from
    // the selection wrapper so missing/tiny frames still degrade safely.
    if (geeItemShow && frame) wrapper.classList.add('item-clip-frame');
    const scale = Number(preview.scale) > 0 ? Number(preview.scale) : 1;
    const frameWidth = (Number(frame?.asset?.width)
      || Number(item?.asset?.width)
      || size.width / scale) * scale;
    const frameHeight = (Number(frame?.asset?.height)
      || Number(item?.asset?.height)
      || size.height / scale) * scale;
    const contentLeft = preview.align === 'custom-width'
      ? Math.max(0, (Number(size.width) - frameWidth) / 2) : 0;
    wrapper.dataset.itemScale = String(scale);
    if (preview.align) wrapper.dataset.itemAlign = preview.align;
    if (preview.customWidth !== undefined) wrapper.dataset.itemCustomWidth = String(preview.customWidth);
    if (preview.imageSource) wrapper.dataset.itemImageSource = preview.imageSource;
    if (preview.displayTarget) wrapper.dataset.itemDisplayTarget = preview.displayTarget;
    if (preview.titleMode !== undefined) wrapper.dataset.itemTitleMode = String(preview.titleMode);
    if (preview.drawEffect !== undefined) wrapper.dataset.itemDrawEffect = String(preview.drawEffect);
    if (preview.lightCode !== undefined) wrapper.dataset.itemLightCode = String(preview.lightCode);
    if (preview.showTips !== undefined) wrapper.dataset.itemShowTips = String(preview.showTips);
    if (preview.effectShow !== undefined) wrapper.dataset.itemEffectShow = String(preview.effectShow);
    if (preview.showStar !== undefined) wrapper.dataset.itemShowStar = String(preview.showStar);
    if (preview.gray) wrapper.classList.add('item-preview-gray');
    let rendered = false;
    if (frame?.asset?.status === 'ready' && frame.asset.url) {
      const frameImage = createAssetImage(frame.asset, '物品框', 'asset-image item-frame-image');
      frameImage.style.width = `${frameWidth}px`;
      frameImage.style.height = `${frameHeight}px`;
      frameImage.style.left = `${contentLeft + (geeItemShow ? 0 : Number(frame.asset.offsetX) || 0) * scale}px`;
      frameImage.style.top = `${(geeItemShow ? 0 : Number(frame.asset.offsetY) || 0) * scale}px`;
      wrapper.appendChild(frameImage);
      rendered = true;
    }
    if (item?.asset?.status === 'ready' && item.asset.url) {
      const grayClass = preview.gray ? ' item-content-gray' : '';
      const image = createAssetImage(
        item.asset,
        preview.label,
        `asset-image item-content-image${grayClass}`
      );
      const itemWidth = (Number(item.asset.width) || 0) * scale;
      const itemHeight = (Number(item.asset.height) || 0) * scale;
      image.style.width = `${itemWidth}px`;
      image.style.height = `${itemHeight}px`;
      // GXX uses integer div (towards zero) and texture pixels, not archive
      // sprite offsets. Other engines retain their existing placement policy.
      const center = geeItemShow ? Math.trunc : Math.round;
      image.style.left = `${contentLeft + center((frameWidth - itemWidth) / 2)
        + (geeItemShow ? 0 : Number(item.asset.offsetX) || 0) * scale}px`;
      image.style.top = `${center((frameHeight - itemHeight) / 2)
        + (geeItemShow ? 0 : Number(item.asset.offsetY) || 0) * scale}px`;
      wrapper.appendChild(image);
      rendered = true;
    }
    renderItemLightEffect(element, wrapper, {
      frameWidth,
      frameHeight,
      contentLeft,
      scale,
    });
    if (!rendered) wrapper.appendChild(createElementPlaceholder(element.itemPreview.label));
    if (!item?.asset?.url && element.itemPreview.message) {
      const runtime = document.createElement('span');
      runtime.className = 'item-runtime-label';
      runtime.textContent = element.itemPreview.label;
      wrapper.appendChild(runtime);
    }
    if (preview.quantity !== undefined && Number.isFinite(Number(preview.quantity))
      && !(Number(preview.quantity) === 0 && (geeItemShow || ['item-show', 'item-show-relative-compat', 'newui-itemshow-996pc'].includes(element.statementId)))) {
      const quantity = document.createElement('span');
      quantity.className = 'item-quantity';
      quantity.textContent = itemQuantityText(preview.quantity, preview.compactQuantity);
      if (preview.quantityColor) quantity.style.color = preview.quantityColor;
      if (geeItemShow) {
        quantity.style.right = frame ? '4px' : '2px';
        quantity.style.bottom = frame ? '2px' : '0px';
        // Delphi clSkyBlue = $00F0CAA6 (BGR), not CSS's named skyblue.
        quantity.style.color = '#a6caf0';
      }
      wrapper.appendChild(quantity);
    }
    if (preview.showStar) {
      const star = document.createElement('span');
      star.className = 'item-runtime-star';
      star.textContent = '☆?';
      star.title = '星级未知';
      wrapper.appendChild(star);
    }
    if (preview.locked) {
      const lock = document.createElement('span');
      lock.className = 'item-lock-indicator';
      lock.setAttribute('aria-label', '已锁定');
      lock.title = '已锁定（Ctrl+F12 静态近似）';
      wrapper.appendChild(lock);
    }
    const hasInteriorContract = preview.showInterior !== undefined
      || preview.dynamicFields?.includes('interior')
      || preview.invalidFields?.includes('interior');
    if (hasInteriorContract) renderCustomItemRuntimeBoundary(preview, wrapper);
    if (preview.mode === 'empty-box') renderItemBoxConstraints(element, wrapper, size);
  }

  function renderItemLightEffect(element, wrapper, geometry) {
    const preview = element.itemPreview?.lightPreview;
    if (!preview) return;
    const frames = Array.isArray(preview.frames) ? preview.frames : [];
    const readyFrames = frames.filter(readyDialogAsset);
    wrapper.dataset.itemLightArchive = String(preview.archiveName || '');
    wrapper.dataset.itemLightStartIndex = String(Number(preview.startIndex) || 0);
    wrapper.dataset.itemLightFrameCount = String(Number(preview.frameCount) || frames.length);
    wrapper.dataset.itemLightReadyCount = String(readyFrames.length);
    wrapper.dataset.itemLightIntervalMs = String(Number(preview.intervalMs) || 200);
    wrapper.dataset.itemLightBlend = String(preview.blendMode || 'unknown');
    wrapper.dataset.itemLightOffsetX = String(Number(preview.offsetX) || 0);
    wrapper.dataset.itemLightOffsetY = String(Number(preview.offsetY) || 0);
    if (frames.length === 0 || readyFrames.length === 0) {
      wrapper.dataset.itemLightStatus = frames.length === 0 ? 'missing' : 'missing-all';
      return;
    }

    let image = document.createElement('img');
    image.className = 'asset-image item-light-image';
    image.draggable = false;
    image.alt = `${element.itemPreview.label || '物品'} 发光`;
    wrapper.appendChild(image);
    const signature = [
      preview.archiveName, preview.startIndex, preview.frameCount,
      preview.intervalMs, preview.offsetX, preview.offsetY,
    ].join('|');
    const state = itemLightStates.get(element.id) || {
      signature,
      startedAt: Date.now(),
      frameIndex: 0,
    };
    if (state.signature !== signature) {
      state.signature = signature;
      state.startedAt = Date.now();
      state.frameIndex = 0;
    }
    itemLightStates.set(element.id, state);
    const scale = Number(geometry.scale) > 0 ? Number(geometry.scale) : 1;
    const applyFrame = index => {
      const frameIndex = Math.max(0, Math.min(frames.length - 1, Number(index) || 0));
      const frame = frames[frameIndex];
      state.frameIndex = frameIndex;
      wrapper.dataset.itemLightFrameIndex = String(frameIndex);
      if (!readyDialogAsset(frame)) {
        image.hidden = true;
        wrapper.dataset.itemLightStatus = frame?.status || 'missing';
        return;
      }
      image.hidden = false;
      image.src = frame.url;
      image.alt = frame.archiveLabel || `${element.itemPreview.label || '物品'} 发光`;
      const frameWidth = Number(frame.width) || 0;
      const frameHeight = Number(frame.height) || 0;
      const left = (Number(geometry.contentLeft) || 0)
        + Math.trunc((Number(geometry.frameWidth) - frameWidth * scale) / 2)
        + ((Number(frame.offsetX) || 0) + (Number(preview.offsetX) || 0) - 1) * scale;
      const top = Math.trunc((Number(geometry.frameHeight) - frameHeight * scale) / 2)
        + ((Number(frame.offsetY) || 0) + (Number(preview.offsetY) || 0) + 1) * scale;
      image.style.left = `${left}px`;
      image.style.top = `${top}px`;
      if (frameWidth > 0) image.style.width = `${frameWidth * scale}px`;
      if (frameHeight > 0) image.style.height = `${frameHeight * scale}px`;
      image.style.mixBlendMode = preview.blendMode === 'src-alpha-color'
        ? 'plus-lighter' : 'normal';
      wrapper.dataset.itemLightStatus = 'ready';
    };
    const update = () => {
      const interval = Math.max(16, Number(preview.intervalMs) || 200);
      const elapsed = Math.max(0, Date.now() - state.startedAt);
      applyFrame(Math.floor(elapsed / interval) % frames.length);
    };
    update();
    if (frames.length > 1) {
      const timer = window.setInterval(update, Math.max(16, Number(preview.intervalMs) || 200));
      animationTimers.push(timer);
    }
  }

  function renderCustomItemRuntimeBoundary(preview, wrapper) {
    const dynamic = preview.dynamicFields?.includes('interior');
    const invalid = preview.invalidFields?.includes('interior');
    const state = dynamic ? 'dynamic'
      : invalid ? 'invalid'
        : preview.showInterior === true ? 'enabled' : 'disabled';
    wrapper.dataset.itemShowInterior = state;
    const boundary = document.createElement('div');
    boundary.className = 'custom-item-runtime-boundary';
    if (state === 'enabled') {
      boundary.textContent = '内观=1 已保留；真实人物/英雄装备内容依赖在线数据（Runtime-data blocked）';
    } else if (state === 'disabled') {
      boundary.textContent = '内观=0；只绘制脚本指定的装备框底图（Runtime-data blocked）';
    } else if (state === 'dynamic') {
      boundary.textContent = '内观是动态值；不借用 MOV 当前值，真实装备内容不可离线确定';
    } else {
      boundary.textContent = '内观参数无效；仅接受 0/1，不强制转换，真实装备内容不可离线确定';
    }
    wrapper.appendChild(boundary);
  }

  function renderItemBoxConstraints(element, wrapper, size) {
    const preview = element.itemPreview;
    const dynamicFields = Array.isArray(preview.dynamicFields) ? preview.dynamicFields : [];
    const invalidFields = Array.isArray(preview.invalidFields) ? preview.invalidFields : [];
    wrapper.classList.add('itembox-preview');
    if (preview.boxIndex !== undefined) wrapper.dataset.itemBoxIndex = String(preview.boxIndex);
    if (Array.isArray(preview.allowedStdModes)) {
      wrapper.dataset.itemBoxAllowedStdModes = preview.allowedStdModes.join(',');
    }
    if (preview.acceptsAnyStdMode !== undefined) {
      wrapper.dataset.itemBoxAcceptsAnyStdMode = String(preview.acceptsAnyStdMode);
    }
    wrapper.dataset.itemBoxBackground = preview.backgroundDisabled === true
      ? 'disabled' : preview.backgroundDisabled === false ? 'enabled' : 'unknown';
    wrapper.dataset.itemBoxConstraintState = dynamicFields.length
      ? 'dynamic' : invalidFields.length ? 'invalid' : 'static';
    if (dynamicFields.length) wrapper.dataset.itemBoxDynamicFields = dynamicFields.join(',');
    if (invalidFields.length) wrapper.dataset.itemBoxInvalidFields = invalidFields.join(',');

    const summary = document.createElement('div');
    summary.className = 'itembox-constraint-summary';
    const parts = [
      `OK框 ${preview.boxIndex ?? '?'}`,
      preview.acceptsAnyStdMode === true
        ? '允许全部 StdMode'
        : Array.isArray(preview.allowedStdModes)
          ? `允许 StdMode：${preview.allowedStdModes.join('、')}`
          : dynamicFields.includes('stdmode')
            ? 'StdMode 动态未知'
            : invalidFields.includes('stdmode')
              ? 'StdMode 无效'
              : 'StdMode 未指定',
      `${Math.round(Number(size.width) || 0)}×${Math.round(Number(size.height) || 0)}`,
      preview.backgroundDisabled === true
        ? '无背景'
        : preview.backgroundDisabled === false
          ? '有背景'
          : dynamicFields.includes('background')
            ? '背景动态未知，不借用当前值'
            : invalidFields.includes('background')
              ? '背景参数无效'
              : '背景状态未知',
    ];
    if (dynamicFields.length) parts.push(`动态字段：${dynamicFields.join('、')}，不借用当前值`);
    if (invalidFields.length) parts.push(`无效字段：${invalidFields.join('、')}`);
    summary.textContent = parts.join(' · ');

    const boundary = document.createElement('div');
    boundary.className = 'itembox-runtime-boundary';
    boundary.textContent = 'Runtime-data blocked：实际拖入物品、人物背包数据及服务器接受/拒绝结果无法离线模拟';
    wrapper.append(summary, boundary);
  }

  function itemQuantityText(quantity, compact) {
    const value = Number(quantity);
    if (!compact || !Number.isFinite(value) || Math.abs(value) < 10000) return String(quantity);
    const units = value / 10000;
    return `${Number.isInteger(units) ? units : units.toFixed(2).replace(/\.?0+$/, '')}W`;
  }

  function renderProgressElement(element, wrapper, size) {
    wrapper.classList.add('layered-progress');
    const sourceProgress = element.progressPreview;
    const slider = element.sliderPreview;
    const dynamicFields = Array.isArray(sourceProgress.dynamicFields)
      ? sourceProgress.dynamicFields.filter(field => !element.localControlState || !['maximum','value'].includes(field)) : [];
    const invalidFields = Array.isArray(sourceProgress.invalidFields)
      ? sourceProgress.invalidFields : [];
    const sliderDynamicFields = Array.isArray(slider?.dynamicFields)
      ? slider.dynamicFields.filter(field => !element.localControlState || !['maximum','value'].includes(field)) : [];
    const sliderInvalidFields = Array.isArray(slider?.invalidFields)
      ? slider.invalidFields : [];
    const progressBlocked = dynamicFields.length > 0 || sliderDynamicFields.length > 0
      ? 'dynamic'
      : invalidFields.length > 0 || sliderInvalidFields.length > 0
        ? 'invalid'
        : 'none';
    const sliderBlocked = slider && progressBlocked !== 'none' ? progressBlocked : '';
    const sliderMaximum = Number(element.localControlState?.maximum ?? slider?.maximum);
    const sliderMinimum = Number(slider?.minimum) || 0;
    const runtimeSliderValue = slider && sliderStates.has(element.id)
      ? Number(sliderStates.get(element.id)) : Number(slider?.initialValue);
    const sliderRatio = slider && !sliderBlocked
      && Number.isFinite(runtimeSliderValue)
      && Number.isFinite(sliderMaximum)
      && sliderMaximum > sliderMinimum
      ? Math.max(0, Math.min(1,
        (runtimeSliderValue - sliderMinimum) / (sliderMaximum - sliderMinimum)))
      : Number.isFinite(Number(sourceProgress.ratio))
        ? Number(sourceProgress.ratio)
        : undefined;
    const progress = slider && !sliderBlocked
      ? {
        ...sourceProgress,
        minimum: sliderMinimum,
        maximum: sliderMaximum,
        value: runtimeSliderValue,
        ratio: sliderRatio,
      }
      : sourceProgress.localDisplayRange
        ? { ...sourceProgress, ...sourceProgress.localDisplayRange }
        : sourceProgress;
    const background = layerFor(element, 'background');
    const fill = layerFor(element, 'progress');
    const thumb = layerFor(element, 'thumb');
    // Keep the original slots. Filtering missing or transparent images here
    // would shift every later frame and shorten the loop.
    const progressFrames = element.animationFrames || [];
    const requestedFrameCount = Number(progress.frameCount);
    if (Number.isFinite(requestedFrameCount) && requestedFrameCount > 0) {
      wrapper.dataset.progressFrameCount = String(Math.trunc(requestedFrameCount));
      wrapper.dataset.progressFrameReadyCount = String(progressFrames.filter(readyDialogAsset).length);
      wrapper.dataset.progressFrameBlankCount = String(progressFrames.filter(frame => frame?.blank === true).length);
    }
    if (progress.frameInterval !== undefined) {
      wrapper.dataset.progressFrameInterval = String(progress.frameInterval);
    }
    if (dynamicFields.length > 0) {
      wrapper.dataset.progressDynamicFields = dynamicFields.join(',');
    }
    if (invalidFields.length > 0) {
      wrapper.dataset.progressInvalidFields = invalidFields.join(',');
    }
    wrapper.dataset.progressBlocked = progressBlocked;
    const localRange = !slider && sourceProgress.localDisplayRange;
    const localRangeDrawable = localRange && !dynamicFields.includes('direction')
      && !invalidFields.includes('direction') && Number.isFinite(progress.direction);
    if (localRangeDrawable) {
      wrapper.dataset.progressDisplayRatio = String(localRange.ratio);
      wrapper.dataset.progressDisplayOrigin = localRange.valueOrigin;
    }
    if (progressBlocked === 'none' && Number.isFinite(Number(progress.direction))) {
      wrapper.dataset.progressDirection = String(Number(progress.direction));
    }
    if (progressBlocked === 'none' && Number.isFinite(Number(progress.ratio))) {
      wrapper.dataset.progressRatio = String(Number(progress.ratio));
    }
    let rendered = false;
    let fillImage = null;
    let thumbImage = null;
    if (background?.asset?.status === 'ready' && background.asset.url) {
      wrapper.appendChild(createAssetImage(background.asset, '进度条底图', 'asset-image progress-background-image'));
      rendered = true;
    }
    const initialFill = progressFrames.length ? progressFrames[0] : fill?.asset;
    if (progressFrames.length || readyDialogAsset(initialFill)) {
      fillImage = document.createElement('img');
      fillImage.className = 'asset-image progress-fill-image';
      fillImage.draggable = false;
      const showFrame = (frame, index) => {
        fillImage.dataset.progressFrameIndex = String(index);
        fillImage.dataset.progressFrameStatus = frame?.blank ? 'blank' : frame?.status || 'missing';
        fillImage.hidden = !readyDialogAsset(frame);
        if (fillImage.hidden) {
          fillImage.alt = '';
          fillImage.removeAttribute('src');
          return;
        }
        fillImage.src = frame.url;
        fillImage.alt = frame.archiveLabel || '进度条图片';
        fillImage.style.left = `${(frame.offsetX || 0) + (progress.offsetX || 0)}px`;
        fillImage.style.top = `${(frame.offsetY || 0) + (progress.offsetY || 0)}px`;
      };
      fillImage.style.clipPath = progressClipPath(
        localRange && !localRangeDrawable ? undefined : progress.ratio,
        progress.direction
      );
      wrapper.appendChild(fillImage);
      rendered = true;
      const frameInterval = Number(progress.frameInterval);
      const intervalDynamic = dynamicFields.includes('frame-interval');
      if (progressBlocked === 'none'
        && progressFrames.length > 1 && frameInterval > 0 && !intervalDynamic) {
        const firstIndex = fill?.assetRef?.imageIndex;
        const signature = `progress|${fill?.assetRef?.willIndex}|${firstIndex}|${progressFrames.length}|${frameInterval}`;
        const previous = animationStates.get(element.id);
        const state = previous?.signature === signature ? previous : { signature, elapsed: 0, frameIndex: 0 };
        animationStates.set(element.id, state);
        playbackTracks.set(element.id, {
          state, firstIndex, frames: progressFrames, interval: Math.max(16, frameInterval),
          paint: index => showFrame(progressFrames[index], index),
        });
      } else showFrame(initialFill, 0);
    }
    if (thumb?.asset?.status === 'ready' && thumb.asset.url) {
      thumbImage = createAssetImage(thumb.asset, '滑块球', 'asset-image slider-thumb-image');
      const trackWidth = Math.max(1, Number(element.width) || size.width);
      const trackHeight = Math.max(1, Number(element.height) || size.height);
      const thumbWidth = Number(thumb.asset.width) || 0;
      const thumbHeight = Number(thumb.asset.height) || 0;
      thumbImage.style.left = `${Math.round(
        Math.max(0, trackWidth - thumbWidth) * (Number(progress.ratio) || 0)
      ) + (thumb.asset.offsetX || 0)}px`;
      thumbImage.style.top = `${Math.round((trackHeight - thumbHeight) / 2)
        + (thumb.asset.offsetY || 0)}px`;
      wrapper.appendChild(thumbImage);
      rendered = true;
    }
    if (!rendered) wrapper.appendChild(createElementPlaceholder('进度条'));
    let caption = null;
    const displayValueSource = (element.displayValueSources || []).find(source => (
      source?.field === 'progress-value'
    ));
    const displayTextSource = (element.displayValueSources || []).find(source => (
      source?.field === 'progress-text'
    ));
    const canShowBlockedSnapshot = progressBlocked === 'dynamic'
      && progress.showCaption === true
      && Boolean(displayValueSource)
      && Number.isFinite(Number(progress.value))
      && Number.isFinite(Number(progress.maximum))
      && !dynamicFields.includes('maximum')
      && !dynamicFields.includes('minimum')
      && !invalidFields.includes('maximum')
      && !invalidFields.includes('minimum');
    const canShowBlockedTextSnapshot = progressBlocked === 'dynamic'
      && Boolean(displayTextSource)
      && typeof progress.text === 'string'
      && progress.text.length > 0;
    if ((progressBlocked === 'none' || canShowBlockedSnapshot || canShowBlockedTextSnapshot || localRangeDrawable)
      && progress.showCaption !== false) {
      caption = document.createElement('span');
      caption.className = 'progress-caption';
      caption.textContent = progressCaption(progress, canShowBlockedSnapshot || Boolean(localRangeDrawable));
      if (canShowBlockedSnapshot || canShowBlockedTextSnapshot) {
        const typedSource = canShowBlockedTextSnapshot ? displayTextSource : displayValueSource;
        caption.dataset.progressDisplayStatus = typedSource.status || 'typed-display';
        caption.dataset.progressDisplayField = typedSource.field || '';
      }
      if (progress.captionColor) {
        caption.style.color = progress.captionColor;
      }
      if (Number.isFinite(Number(progress.fontSize)) && Number(progress.fontSize) > 0) {
        caption.style.fontSize = `${Number(progress.fontSize)}px`;
      }
      if (Number.isFinite(Number(progress.outlineWidth))) {
        caption.style.webkitTextStrokeWidth = `${Math.max(0, Number(progress.outlineWidth))}px`;
      }
      if (progress.outlineColor) caption.style.webkitTextStrokeColor = progress.outlineColor;
      const captionOffsetX = Number(progress.captionOffsetX) || 0;
      const captionOffsetY = Number(progress.captionOffsetY) || 0;
      caption.style.transform = `translate(${captionOffsetX}px, ${captionOffsetY}px)`;
      wrapper.appendChild(caption);
    }
    if (slider) {
      const control = document.createElement('button');
      control.type = 'button';
      control.className = 'slider-hitarea';
      control.setAttribute('role', 'slider');
      control.setAttribute('aria-label', '滑动拉杆本地预览');
      control.setAttribute('aria-valuemin', String(sliderMinimum));
      if (!sliderBlocked && Number.isFinite(sliderMaximum)) {
        control.setAttribute('aria-valuemax', String(sliderMaximum));
      }
      control.setAttribute('aria-disabled', String(Boolean(sliderBlocked)));
      control.dataset.sliderInteractive = String(!sliderBlocked);
      control.dataset.sliderBlocked = sliderBlocked || 'none';
      control.dataset.sliderVariable = slider.variableName || '';
      control.dataset.sliderQuantization = 'nearest-integer-preview-convention';
      const runtimeLabel = document.createElement('span');
      runtimeLabel.className = 'slider-runtime-value';
      let pointerSubmittedAt = -Infinity;
      const updateSlider = clientX => {
        if (sliderBlocked) return;
        const rect = wrapper.getBoundingClientRect();
        const ratio = rect.width > 0
          ? Math.max(0, Math.min(1, (Number(clientX) - rect.left) / rect.width)) : 0;
        const value = Math.max(sliderMinimum, Math.min(sliderMaximum, Math.round(sliderMinimum + ratio * (sliderMaximum - sliderMinimum))));
        const normalizedRatio = (value - sliderMinimum) / (sliderMaximum - sliderMinimum);
        sliderStates.set(element.id, value);
        refreshClientSliderText(element.id, value);
        control.dataset.sliderValue = String(value);
        control.setAttribute('aria-valuenow', String(value));
        wrapper.dataset.sliderValue = String(value);
        if (fillImage) fillImage.style.clipPath = progressClipPath(normalizedRatio, progress.direction);
        if (thumbImage) {
          const trackWidth = Math.max(1, Number(element.width) || size.width);
          const thumbWidth = Number(thumb?.asset?.width) || 0;
          thumbImage.style.left = `${Math.round(
            Math.max(0, trackWidth - thumbWidth) * normalizedRatio
          ) + (Number(thumb?.asset?.offsetX) || 0)}px`;
        }
        if (caption) {
          caption.textContent = progressCaption({
            ...progress,
            value,
            ratio: normalizedRatio,
          });
        }
        runtimeLabel.textContent = slider.variableName
          ? `${slider.variableName}=${value}（仅本地预览，不提交服务器）`
          : `${value}（仅本地预览，不提交服务器变量）`;
        if (!element.localControlTarget) simulateTypedRuntimeAction(element, wrapper, 'change');
      };
      if (!sliderBlocked && Number.isFinite(runtimeSliderValue)) {
        control.dataset.sliderValue = String(runtimeSliderValue);
        wrapper.dataset.sliderValue = String(runtimeSliderValue);
        control.setAttribute('aria-valuenow', String(runtimeSliderValue));
        runtimeLabel.textContent = slider.variableName
          ? `${slider.variableName}=${runtimeSliderValue}（仅本地预览，不提交服务器）`
          : `${runtimeSliderValue}（仅本地预览，不提交服务器变量）`;
      } else {
        runtimeLabel.textContent = sliderBlocked === 'dynamic'
          ? '最大值或默认值为动态表达式，确定性交互已禁用'
          : '最大值或默认值无效，确定性交互已禁用';
      }
      control.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        if (element.localControlTarget && performance.now() - pointerSubmittedAt < 350) return;
        if (event.detail !== 0 || event.clientX !== 0) updateSlider(event.clientX);
        selectElement(element.id);
        if (element.localControlTarget) simulateRuntimeAction(element, wrapper, 'change');
      });
      control.addEventListener('keydown', event => {
        if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key)) return;
        event.preventDefault(); event.stopPropagation();
        if (sliderBlocked) return;
        const current = Number(sliderStates.get(element.id));
        const next = event.key === 'Home' ? sliderMinimum : event.key === 'End' ? sliderMaximum
          : current + (['ArrowRight','ArrowUp'].includes(event.key) ? 1 : -1);
        const rect = wrapper.getBoundingClientRect();
        updateSlider(rect.left + rect.width * (Math.max(sliderMinimum,Math.min(sliderMaximum,next))-sliderMinimum)/(sliderMaximum-sliderMinimum));
        selectElement(element.id);
        if (element.localControlTarget) simulateRuntimeAction(element, wrapper, 'change');
      });
      control.addEventListener('mousedown', event => {
        event.preventDefault();
        event.stopPropagation();
        if (sliderBlocked) return;
        updateSlider(event.clientX);
        const move = moveEvent => {
          moveEvent.preventDefault();
          moveEvent.stopPropagation();
          updateSlider(moveEvent.clientX);
        };
        const up = upEvent => {
          upEvent.preventDefault();
          upEvent.stopPropagation();
          updateSlider(upEvent.clientX);
          window.removeEventListener('mousemove', move);
          window.removeEventListener('mouseup', up);
          if (wrapper.isConnected && element.localControlTarget) {
            pointerSubmittedAt = performance.now();
            simulateRuntimeAction(element, wrapper, 'change');
          }
        };
        window.addEventListener('mousemove', move);
        window.addEventListener('mouseup', up);
      });
      const dragHandle = element.editable ? document.createElement('span') : undefined;
      if (dragHandle) {
        dragHandle.className = 'slider-drag-handle';
        dragHandle.tabIndex = 0;
        dragHandle.setAttribute('role', 'button');
        dragHandle.setAttribute('aria-label', '选择并拖动滑动条；方向键微调坐标');
        dragHandle.title = '拖动滑动条；选中后可用方向键微调坐标';
        dragHandle.addEventListener('focus', () => selectElement(element.id, false));
      }
      wrapper.append(runtimeLabel, control, ...(dragHandle ? [dragHandle] : []));
    }
    if (progress.endValue !== undefined) {
      const startValue = Number(progress.value);
      const endValue = Number(progress.endValue);
      const maximum = Number(progress.maximum);
      const intervalMs = Number(progress.valueIntervalMs);
      const valueStep = Number(progress.valueStep);
      wrapper.dataset.progressStart = String(progress.value);
      wrapper.dataset.progressEnd = String(progress.endValue);
      wrapper.dataset.progressMaximum = String(progress.maximum);
      wrapper.dataset.progressValueIntervalMs = String(progress.valueIntervalMs);
      wrapper.dataset.progressValueStep = String(progress.valueStep);
      const runtimeDynamic = dynamicFields.some(field => [
        'minimum', 'maximum', 'value', 'end-value', 'value-interval', 'value-step',
      ].includes(field));
      const updateValue = (currentValue, running) => {
        const denominator = maximum - Number(progress.minimum);
        const ratio = denominator > 0
          ? Math.max(0, Math.min(1, (currentValue - Number(progress.minimum)) / denominator))
          : 0;
        wrapper.dataset.progressCurrent = String(currentValue);
        wrapper.dataset.progressRunning = String(running);
        if (fillImage) fillImage.style.clipPath = progressClipPath(ratio, progress.direction);
        if (caption) caption.textContent = progressCaption({ ...progress, value: currentValue, ratio });
      };
      const canAnimate = progressBlocked === 'none'
        && !runtimeDynamic
        && Number.isFinite(startValue)
        && Number.isFinite(endValue)
        && Number.isFinite(maximum)
        && Number.isFinite(intervalMs)
        && Number.isFinite(valueStep)
        && endValue > startValue
        && intervalMs > 0
        && valueStep > 0;
      // A typed blocked value is a caption-only snapshot.  It must not drive
      // fill clipping, thumb position, completion state, or animation.
      if (progressBlocked === 'none') updateValue(startValue, canAnimate);
      if (canAnimate) {
        let currentValue = startValue;
        const timer = window.setInterval(() => {
          currentValue = Math.min(endValue, currentValue + valueStep);
          const running = currentValue < endValue;
          updateValue(currentValue, running);
          if (!running) {
            window.clearInterval(timer);
            animationTimers = animationTimers.filter(value => value !== timer);
            simulateTypedRuntimeAction(element, wrapper, 'completion');
          }
        }, Math.max(16, intervalMs));
        animationTimers.push(timer);
      } else if (
        progressBlocked === 'none'
        && Number.isFinite(startValue)
        && Number.isFinite(endValue)
        && startValue >= endValue
      ) {
        simulateTypedRuntimeAction(element, wrapper, 'completion');
      }
    }
    if (progressBlocked !== 'none') {
      wrapper.dataset.progressRunning = 'false';
      const boundary = document.createElement('div');
      boundary.className = 'progress-runtime-boundary';
      const details = [];
      if (localRangeDrawable) details.push(`当前范围和比例按${localRange.valueOrigin === 'preview-input' ? '本地输入值' : '源码确定值'}显示；不启动动态计时或完成事件`);
      if (dynamicFields.length || sliderDynamicFields.length) {
        const unresolved = [...new Set([...dynamicFields, ...sliderDynamicFields])]
          .filter(field => !localRangeDrawable || !['minimum', 'maximum', 'value'].includes(field));
        if (unresolved.length) details.push(`动态字段 ${unresolved.join('、')} 不借用 MOV 当前值`);
      }
      if (invalidFields.length || sliderInvalidFields.length) {
        details.push(`无效字段 ${[...new Set([...invalidFields, ...sliderInvalidFields])].join('、')}，不能确定性绘制`);
      }
      boundary.textContent = details.join('；');
      wrapper.appendChild(boundary);
    }
  }

  function progressClipPath(ratio, direction) {
    const hidden = Math.round((1 - Math.max(0, Math.min(1, Number(ratio) || 0))) * 10000) / 100;
    if (Number(direction) === 1) return `inset(0 0 0 ${hidden}%)`;
    if (Number(direction) === 2) return `inset(0 0 ${hidden}% 0)`;
    if (Number(direction) === 3) return `inset(${hidden}% 0 0 0)`;
    return `inset(0 ${hidden}% 0 0)`;
  }

  function progressCaption(progress, useTypedSnapshot = false) {
    const minimum = Number(progress.minimum);
    const maximumNumber = Number(progress.maximum);
    const valueNumber = Number(progress.value);
    const ratioNumber = Number(progress.ratio);
    const displayRatio = Number.isFinite(ratioNumber)
      ? ratioNumber
      : useTypedSnapshot
        && Number.isFinite(valueNumber)
        && Number.isFinite(maximumNumber)
        && maximumNumber > (Number.isFinite(minimum) ? minimum : 0)
        ? (valueNumber - (Number.isFinite(minimum) ? minimum : 0))
          / (maximumNumber - (Number.isFinite(minimum) ? minimum : 0))
        : 0;
    const percent = Math.round(Math.max(0, Math.min(1, displayRatio)) * 100);
    const dynamicFields = progress.dynamicFields || [];
    const value = !useTypedSnapshot && dynamicFields.includes('value')
      ? '?' : String(progress.value);
    const maximum = !useTypedSnapshot && dynamicFields.includes('maximum')
      ? '?' : String(progress.maximum);
    const ratio = !useTypedSnapshot
      && dynamicFields.some(field => ['minimum', 'maximum', 'value'].includes(field))
      ? '?' : String(percent);
    if (progress.captionMode === 'percent') return `${ratio}%`;
    return String(progress.text || `${percent}%`)
      .replace(/%p/gi, value)
      .replace(/%m/gi, maximum)
      .replace(/%r/gi, ratio);
  }

  function renderContainerElement(element, wrapper) {
    wrapper.classList.add('container-preview', `container-${element.containerPreview.variant}`);
    if (element.containerPreview.variant === 'line-break') {
      wrapper.hidden = true;
      wrapper.setAttribute('aria-hidden', 'true');
      return;
    }
    if (element.containerPreview.variant === 'list') {
      const preview = element.containerPreview;
      const runtimeStatus = preview.interactionStatus
        || (preview.invalidFields?.length
          ? 'blocked-invalid'
          : preview.dynamicFields?.length
            ? 'blocked-dynamic'
            : preview.touchEnabled === false ? 'disabled' : 'local-only');
      const currentOffset = listScrollOffset(element);
      wrapper.dataset.listDirection = preview.direction || 'unknown';
      wrapper.dataset.listGap = String(Number(preview.gap) || 0);
      wrapper.dataset.listDefaultIndex = String(Number(preview.defaultIndex) || 0);
      wrapper.dataset.listRequestedDefaultIndex = preview.requestedDefaultIndex === undefined
        ? '' : String(preview.requestedDefaultIndex);
      wrapper.dataset.listEffectiveDefaultIndex = String(Number(
        preview.effectiveDefaultIndex ?? preview.defaultIndex
      ) || 0);
      wrapper.dataset.listRuntimeStatus = runtimeStatus;
      wrapper.dataset.listLocalOnly = preview.localOnly === false ? 'false' : 'true';
      wrapper.dataset.listScrollOffset = String(currentOffset);
      if (preview.direction === 'both') wrapper.dataset.listScrollOffsetX = String(listScrollOffset(element, true));
      if (preview.reload !== undefined) wrapper.dataset.listReload = preview.reload ? '1' : '0';
      wrapper.dataset.listContentWidth = String(Number(preview.contentWidth) || 0);
      wrapper.dataset.listContentHeight = String(Number(preview.contentHeight) || 0);
      wrapper.dataset.listViewportClipped = preview.viewportClipped ? 'true' : 'false';
      wrapper.dataset.listScrollbarMode = preview.scrollbarMode || 'none';
      wrapper.dataset.listTouchEnabled = preview.touchEnabled === undefined
        ? 'unknown' : String(preview.touchEnabled);
      wrapper.dataset.listDynamicFields = (preview.dynamicFields || []).join(',');
      wrapper.dataset.listInvalidFields = (preview.invalidFields || []).join(',');
      wrapper.dataset.listDefaultFields = (preview.defaultFields || []).join(',');
      wrapper.dataset.listReservedFields = (preview.reservedFields || []).join(',');
      if (preview.rememberScrollPosition !== undefined) {
        wrapper.dataset.listRememberScrollPosition = String(preview.rememberScrollPosition);
      }
      if (preview.bounce !== undefined) {
        wrapper.dataset.listBounce = String(preview.bounce);
      }
      bindListViewportInteraction(element, wrapper);
    }
    if (element.containerPreview.borderColor) {
      wrapper.style.borderColor = element.containerPreview.borderColor;
    }
    if (element.statementId === 'newui-layout-996pc') {
      wrapper.classList.add('container-newui-layout');
      wrapper.style.backgroundColor = element.containerPreview.fillColor || 'transparent';
    } else if (element.containerPreview.fillColor) {
      wrapper.style.backgroundColor = element.containerPreview.fillColor;
    }
    const label = document.createElement('span');
    label.className = 'container-label';
    label.textContent = element.containerPreview.label;
    wrapper.appendChild(label);
    if (element.containerPreview.variant === 'list') {
      renderListRuntimeBoundary(element, wrapper);
    }
    if (element.containerPreview.variant === 'item-grid') {
      const preview = element.containerPreview;
      wrapper.dataset.gridSource = preview.gridSource || 'unknown';
      wrapper.dataset.gridSelectionMode = preview.selectionMode || 'unknown';
      wrapper.dataset.gridShowTips = preview.showTips === undefined
        ? 'unknown' : String(preview.showTips);
      wrapper.dataset.gridShowStar = preview.showStar === undefined
        ? 'unknown' : String(preview.showStar);
      const columns = Math.max(1, Number(element.containerPreview.columns) || 1);
      const rows = Math.max(1, Number(element.containerPreview.rows) || 1);
      const cellWidth = Math.max(1, Number(element.containerPreview.cellWidth) || 40);
      const cellHeight = Math.max(1, Number(element.containerPreview.cellHeight) || 40);
      const cellGap = element.containerPreview.cellGap === undefined
        ? 2 : Math.max(0, Number(element.containerPreview.cellGap) || 0);
      const grid = document.createElement('div');
      grid.className = 'item-grid-preview';
      grid.dataset.cellWidth = String(cellWidth);
      grid.dataset.cellHeight = String(cellHeight);
      grid.dataset.cellGap = String(cellGap);
      grid.style.gridTemplateColumns = `repeat(${columns}, ${cellWidth}px)`;
      grid.style.gridTemplateRows = `repeat(${rows}, ${cellHeight}px)`;
      grid.style.gap = `${cellGap}px`;
      for (let index = 0; index < (element.containerPreview.cellCount || 1); index++) {
        const cell = document.createElement('span');
        cell.className = 'item-grid-cell item-grid-runtime-cell';
        cell.style.width = `${cellWidth}px`;
        cell.style.height = `${cellHeight}px`;
        cell.dataset.gridCellIndex = String(index);
        cell.dataset.runtimeSource = preview.gridSource || 'unknown';
        cell.setAttribute('aria-label', `第 ${index + 1} 格`);
        const empty = document.createElement('span');
        empty.className = 'item-grid-runtime-empty';
        empty.textContent = '运行时';
        cell.appendChild(empty);
        if (preview.showStar) {
          const star = document.createElement('span');
          star.className = 'item-grid-runtime-star';
          star.textContent = '☆?';
          star.title = '星级未知';
          cell.appendChild(star);
        }
        if (preview.showTips) {
          cell.dataset.runtimeTooltip = 'true';
          attachDialogTooltip(cell, {
            kind: 'item',
            lines: [[{
              text: '运行时背包/装备内容无法离线还原',
              color: '#ffd479',
            }], [{
              text: 'Ctrl+F12 仅展示槽位、筛选和选择配置，不伪造人物或英雄物品。',
            }]],
          });
        }
        grid.appendChild(cell);
      }
      wrapper.appendChild(grid);
      const status = document.createElement('span');
      status.className = 'item-grid-runtime-status';
      status.textContent = itemGridRuntimeSummary(preview);
      wrapper.appendChild(status);
    }
    if (element.containerPreview.variant === 'list') renderListScrollbar(element, wrapper);
  }

  function itemGridRuntimeSummary(preview) {
    const parts = ['运行时内容边界：背包/装备物品无法离线还原'];
    if (preview.filterCondition !== undefined) parts.push(`condition=${preview.filterCondition}`);
    if (preview.equipmentPositions !== undefined) parts.push(`positions=${preview.equipmentPositions}`);
    if (preview.selectedUniqueIds?.length) {
      parts.push(`selected IDs=${preview.selectedUniqueIds.join(',')}`);
    }
    if (preview.selectionMode) parts.push(`selecttype=${preview.selectionMode}`);
    if (preview.excludedUniqueIds?.length) parts.push(`exclude=${preview.excludedUniqueIds.join(',')}`);
    if (preview.excludedItemIds?.length) parts.push(`filter1=${preview.excludedItemIds.join(',')}`);
    if (preview.excludedItemNames?.length) parts.push(`filter2=${preview.excludedItemNames.join(',')}`);
    if (preview.includedItemRefs?.length) parts.push(`filter3=${preview.includedItemRefs.join(',')}`);
    if (preview.excludeBound !== undefined) parts.push(`exbind=${preview.excludeBound ? 1 : 0}`);
    if (preview.filterStar !== undefined) parts.push(`conditionEx=${preview.filterStar ? 1 : 0}`);
    if (preview.starLevel !== undefined) parts.push(`conditionParam=${preview.starLevel}`);
    if (preview.starCondition !== undefined) parts.push(`conditionOnOff=${preview.starCondition}`);
    if (preview.dynamicFields?.length) parts.push(`动态=${preview.dynamicFields.join(',')}`);
    if (preview.invalidFields?.length) parts.push(`无效=${preview.invalidFields.join(',')}`);
    return parts.join('；');
  }

  function renderListScrollbar(element, wrapper, extraAxis = false) {
    const preview = element.containerPreview;
    if (preview.scrollbarMode === 'client-default') {
      const boundary = document.createElement('span');
      boundary.className = 'container-client-default-scrollbar';
      boundary.textContent = '客户端默认滑块（素材未公开）';
      wrapper.appendChild(boundary);
      return;
    }
    if (preview.direction === 'both' && !extraAxis) renderListScrollbar(element, wrapper, true);
    const horizontal = extraAxis || preview.direction === 'horizontal';
    const scrollLayer = role => {
      const diagnostic = (preview.scrollbarDiagnostics || []).find(
        field => field.role === role && (field.axis === 'horizontal') === extraAxis
      );
      return diagnostic?.asset ? diagnostic : preview.direction === 'both' ? null : layerFor(element, role);
    };
    const parts = [
      ['scrollbar', '滚动条底图'],
      ['scroll-start', horizontal ? '向左箭头' : '向上箭头'],
      ['scroll-thumb', '滚动滑块'],
      ['scroll-end', horizontal ? '向右箭头' : '向下箭头'],
    ].map(([role, label]) => ({
      role,
      label,
      layer: scrollLayer(role),
      hover: scrollLayer(`${role}-hover`),
      pressed: scrollLayer(`${role}-pressed`),
    }));
    const ready = new Map(parts.filter(part => (
      part.layer?.asset?.status === 'ready' && part.layer.asset.url
    )).map(part => [part.role, part]));
    const viewportMain = Math.max(0, Number(horizontal ? element.width : element.height) || 0);
    const contentMain = Math.max(0, Number(
      horizontal ? preview.contentWidth : preview.contentHeight
    ) || 0);
    const scrollRange = Math.max(0, contentMain - viewportMain);
    const ratio = scrollRange > 0
      ? Math.max(0, Math.min(1, listScrollOffset(element, horizontal) / scrollRange))
      : 0;
    const startExtent = listScrollbarAssetExtent(ready.get('scroll-start')?.layer?.asset, horizontal);
    const endExtent = listScrollbarAssetExtent(ready.get('scroll-end')?.layer?.asset, horizontal);
    const thumbExtent = listScrollbarAssetExtent(ready.get('scroll-thumb')?.layer?.asset, horizontal);
    const thumbTravel = Math.max(0, viewportMain - startExtent - endExtent - thumbExtent);

    for (const part of parts) {
      const asset = part.layer?.asset;
      if (!asset || asset.status !== 'ready' || !asset.url) continue;
      const image = createAssetImage(
        asset,
        part.label,
        `asset-image container-scrollbar-part container-${part.role}-image`
      );
      positionListScrollbarPart(
        image,
        part.role,
        asset,
        horizontal,
        startExtent + Math.round(thumbTravel * ratio)
      );
      if (part.role !== 'scrollbar') {
        bindListScrollbarStates(
          image,
          part,
          horizontal,
          startExtent + Math.round(thumbTravel * ratio)
        );
        bindListScrollControl(
          image,
          element,
          part.role,
          horizontal,
          scrollRange,
          thumbTravel
        );
      }
      wrapper.appendChild(image);
    }
  }

  function renderListRuntimeBoundary(element, wrapper) {
    const preview = element.containerPreview || {};
    const status = preview.interactionStatus
      || (preview.invalidFields?.length
        ? 'blocked-invalid'
        : preview.dynamicFields?.length
          ? 'blocked-dynamic'
          : preview.touchEnabled === false ? 'disabled' : 'local-only');
    const details = [];
    if (status === 'blocked-dynamic') {
      details.push(`动态字段 ${(preview.dynamicFields || []).join('、') || '未知'} 不借用 MOV 当前值；滚动交互和推测素材已禁用`);
    } else if (status === 'blocked-invalid') {
      details.push(`无效字段 ${(preview.invalidFields || []).join('、') || '未知'}；滚动交互和推测素材已禁用`);
    } else if (status === 'disabled') {
      details.push('cantouch=0：本地滚动交互已禁用；Slider=0 时不绘制滚动条素材');
    } else {
      details.push('Partial simulation：仅本地滚动预览，不提交服务器，不执行客户端或宿主动作');
    }
    if (preview.direction === 'both') details.push('双向列表可用滚轮纵向滚动，按住 Shift 滚动可横向移动。');
    if (preview.reload === false) details.push('reload=0，刷新时保留列表位置。');
    if (preview.rememberScrollPosition === true) {
      details.push('GOM 记录滚动位置仅保留配置；跨真实 NPC 刷新的客户端运行时生命周期无法离线复现');
    }
    if (preview.reservedFields?.length) {
      details.push(`GEE/LFM 预留字段 reserved：${preview.reservedFields.join('、')}；仅保留源码，不解释为客户端行为`);
    }
    if (preview.bounce !== undefined && Number(preview.bounce) !== 0) {
      details.push('bounce 阻尼和回弹曲线未公开，离线预览严格限制在内容边界');
    }
    if (preview.scrollbarMode === 'client-default') {
      details.push('客户端默认 Slider 素材映射未公开，不猜测像素外观');
    }
    const boundary = document.createElement('span');
    boundary.className = `listview-runtime-boundary listview-runtime-${status}`;
    boundary.dataset.listRuntimeStatus = status;
    boundary.textContent = details.join('；');
    wrapper.appendChild(boundary);
  }

  function listScrollMap(element, horizontal) {
    return horizontal && element.containerPreview?.direction === 'both' ? listHorizontalOffsets : listScrollOffsets;
  }

  function listScrollOffset(element, horizontal = element.containerPreview?.direction === 'horizontal') {
    const initial = Number(element.containerPreview?.scrollOffset) || 0;
    const stored = Number(listScrollMap(element, horizontal).get(element.id));
    return clampListScrollOffset(element, Number.isFinite(stored) ? stored : initial, horizontal);
  }

  function listInteractionDisabled(element) {
    const preview = element.containerPreview || {};
    return preview.touchEnabled === false
      || preview.interactionStatus === 'blocked-dynamic'
      || preview.interactionStatus === 'blocked-invalid'
      || preview.interactionStatus === 'disabled'
      || (preview.interactionStatus === undefined
        && Boolean(preview.dynamicFields?.length || preview.invalidFields?.length));
  }

  function listScrollRange(element, horizontal) {
    const preview = element.containerPreview || {};
    const viewportMain = Math.max(0, Number(horizontal ? element.width : element.height) || 0);
    const contentMain = Math.max(0, Number(
      horizontal ? preview.contentWidth : preview.contentHeight
    ) || 0);
    return Math.max(0, contentMain - viewportMain);
  }

  function clampListScrollOffset(element, value, horizontal) {
    return Math.max(0, Math.min(listScrollRange(element, horizontal), Number(value) || 0));
  }

  function setListScrollOffset(element, value, horizontal) {
    const next = clampListScrollOffset(element, value, horizontal);
    const current = listScrollOffset(element, horizontal);
    if (Math.abs(next - current) < .01) return false;
    listScrollMap(element, horizontal).set(element.id, next);
    renderScene();
    renderInspector();
    return true;
  }

  function listScrollStep(element, horizontal) {
    const preview = element.containerPreview || {};
    const children = (currentScene()?.elements || []).filter(candidate => (
      candidate.parentElementId === element.id
    ));
    const first = children[0];
    const extent = Number(horizontal ? first?.width : first?.height) || 32;
    return Math.max(1, extent + (Number(preview.gap) || 0));
  }

  function bindListWheelInteraction(element, wrapper) {
    // Logical children are flattened DOM siblings. Route wheel input from the
    // actual hit element through its list ancestors, just as nested DOM would.
    const lists = [
      ...(element.containerPreview?.variant === 'list' ? [element] : []),
      ...listViewAncestors(element),
    ].filter(list => !listInteractionDisabled(list));
    if (!lists.length) return;
    wrapper.addEventListener('wheel', event => {
      if (event.defaultPrevented || event.ctrlKey) return;
      for (const list of lists) {
        const horizontal = list.containerPreview.direction === 'horizontal' ||
          (list.containerPreview.direction === 'both' && (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)));
        const primary = horizontal
          ? (Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY)
          : event.deltaY;
        if (!primary) continue;
        const unit = event.deltaMode === 1 ? 16
          : event.deltaMode === 2 ? Number(horizontal ? list.width : list.height) || 1
          : 1 / zoom;
        if (!setListScrollOffset(list, listScrollOffset(list, horizontal) + primary * unit, horizontal)) continue;
        event.preventDefault();
        event.stopPropagation();
        break;
      }
    }, { passive: false });
  }

  function bindListViewportInteraction(element, wrapper) {
    if (listInteractionDisabled(element)) return;
    let touchStart = null;
    wrapper.addEventListener('touchstart', event => {
      const touch = event.touches?.[0];
      if (!touch) return;
      touchStart = {
        x: touch.clientX,
        y: touch.clientY,
        offset: listScrollOffset(element),
        offsetX: listScrollOffset(element, true),
      };
    }, { passive: true });
    wrapper.addEventListener('touchmove', event => {
      if (!touchStart) return;
      const touch = event.touches?.[0];
      if (!touch) return;
      const horizontal = element.containerPreview.direction === 'horizontal';
      const delta = horizontal ? touchStart.x - touch.clientX : touchStart.y - touch.clientY;
      event.preventDefault();
      event.stopPropagation();
      if (element.containerPreview.direction === 'both') {
        setListScrollOffset(element, touchStart.offsetX + (touchStart.x - touch.clientX) / zoom, true);
      }
      setListScrollOffset(element, touchStart.offset + delta / zoom, horizontal);
    }, { passive: false });
    wrapper.addEventListener('touchend', () => { touchStart = null; }, { passive: true });
    wrapper.addEventListener('touchcancel', () => { touchStart = null; }, { passive: true });
  }

  function bindListScrollControl(image, element, role, horizontal, scrollRange, thumbTravel) {
    if (listInteractionDisabled(element)) {
      image.classList.add('list-scroll-disabled');
      return;
    }
    if (role === 'scroll-start' || role === 'scroll-end') {
      image.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        const direction = role === 'scroll-start' ? -1 : 1;
        setListScrollOffset(element, listScrollOffset(element, horizontal) + direction * listScrollStep(element, horizontal), horizontal);
      });
      return;
    }
    if (role !== 'scroll-thumb' || scrollRange <= 0 || thumbTravel <= 0) return;
    image.addEventListener('mousedown', event => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      listScrollDrag = {
        elementId: element.id,
        horizontal,
        client: horizontal ? event.clientX : event.clientY,
        offset: listScrollOffset(element, horizontal),
        scrollRange,
        thumbTravel,
      };
    });
  }

  function bindListScrollbarStates(image, part, horizontal, thumbPosition) {
    const normal = part.layer?.asset;
    const hover = part.hover?.asset;
    const pressed = part.pressed?.asset;
    image.classList.add('container-scrollbar-control');
    image.dataset.listScrollPart = part.role;
    const show = (asset, state) => {
      const current = asset?.status === 'ready' && asset.url ? asset : normal;
      if (!current?.url) return;
      image.src = current.url;
      image.alt = current.archiveLabel || part.label;
      image.dataset.listScrollState = current === normal ? 'normal' : state;
      positionListScrollbarPart(image, part.role, current, horizontal, thumbPosition);
    };
    show(normal, 'normal');
    image.addEventListener('mouseenter', () => show(hover, 'hover'));
    image.addEventListener('mouseleave', () => show(normal, 'normal'));
    image.addEventListener('mousedown', event => {
      event.preventDefault();
      event.stopPropagation();
      show(pressed || hover, pressed?.url ? 'pressed' : 'hover');
    });
    image.addEventListener('mouseup', event => {
      show(hover, 'hover');
    });
  }

  function listScrollbarAssetExtent(asset, horizontal) {
    return Math.max(0, Number(horizontal ? asset?.width : asset?.height) || 0);
  }

  function positionListScrollbarPart(image, role, asset, horizontal, thumbPosition) {
    const offsetX = Number(asset.offsetX) || 0;
    const offsetY = Number(asset.offsetY) || 0;
    image.style.left = 'auto';
    image.style.right = 'auto';
    image.style.top = 'auto';
    image.style.bottom = 'auto';
    if (horizontal) {
      image.style.bottom = `${-offsetY}px`;
      if (role === 'scroll-end') image.style.right = `${-offsetX}px`;
      else image.style.left = `${(role === 'scroll-thumb' ? thumbPosition : 0) + offsetX}px`;
    } else {
      image.style.right = `${-offsetX}px`;
      if (role === 'scroll-end') image.style.bottom = `${-offsetY}px`;
      else image.style.top = `${(role === 'scroll-thumb' ? thumbPosition : 0) + offsetY}px`;
    }
  }

  function cycleCanvasSelection(event) {
    if (!event.altKey || event.button !== 0 || isRunMode()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type !== 'click') return;
    // Chromium applies zoom, list clipping, visibility and paint order before
    // constructing this stack. Ignore descendants of the same logical layer.
    const ids = [...new Set(document.elementsFromPoint(event.clientX, event.clientY)
      .map(node => node.closest('.canvas-element[data-element-id]'))
      .filter(node => node && elements.dialogCanvas.contains(node))
      .map(node => node.dataset.elementId))];
    if (ids.length) selectElement(ids[(ids.indexOf(selectedElementId) + 1) % ids.length]);
  }

  function syncSelectionOutline() {
    // A pseudo-element inside a selected container would sit behind its
    // children. Give only the outline a high z-index, never the hit target.
    let outline = elements.dialogCanvas.querySelector('.canvas-selection-outline');
    const node = !isRunMode() && selectedElementId && canvasNode(selectedElementId);
    if (!node || !node.classList.contains('canvas-element') || node.style.visibility === 'hidden'
      || node.dataset.listClip === 'outside') {
      outline?.remove();
      return;
    }
    if (!outline) {
      outline = document.createElement('div');
      outline.className = 'canvas-selection-outline';
      outline.setAttribute('aria-hidden', 'true');
      elements.dialogCanvas.appendChild(outline);
    }
    const box = canvasNodeBox(node);
    const left = Number(node.dataset.listClipLeft || 0), top = Number(node.dataset.listClipTop || 0);
    const right = Number(node.dataset.listClipRight || 0), bottom = Number(node.dataset.listClipBottom || 0);
    outline.style.left = `${box.x + left - 3}px`;
    outline.style.top = `${box.y + top - 3}px`;
    outline.style.width = `${box.width - left - right + 6}px`;
    outline.style.height = `${box.height - top - bottom + 6}px`;
  }

  function selectElement(id, focusCanvas = true) {
    if (isRunMode()) return;
    const previousId = selectedElementId;
    selectedElementId = id;
    if (previousId && previousId !== id) canvasNode(previousId)?.classList.remove('selected');
    canvasNode(id)?.classList.add('selected');
    syncSelectionOutline();
    syncLayerSelection();
    refreshPlaybackUI();
    renderInspector();
    if (focusCanvas) elements.canvasViewport.focus({ preventScroll: true });
  }

  function startDrag(event, element) {
    if (event.button !== 0 || isRunMode()) return;
    selectElement(element.id);
    if (!canEditPosition(element)) return;
    event.preventDefault();
    const before = positionFor(element.id, element);
    const beforeLocal = localPositionFor(element.id, element);
    drag = {
      id: element.id,
      clientX: event.clientX,
      clientY: event.clientY,
      before: { x: before.x, y: before.y },
      last: { x: before.x, y: before.y },
      beforeLocal: { ...beforeLocal },
      lastLocal: { ...beforeLocal },
      moved: false,
    };
    const node = canvasNode(element.id);
    if (node) node.classList.add('dragging');
  }

  function onDragMove(event) {
    if (listScrollDrag) {
      const element = findElement(listScrollDrag.elementId);
      if (!element) {
        listScrollDrag = null;
        return;
      }
      event.preventDefault();
      const client = listScrollDrag.horizontal ? event.clientX : event.clientY;
      const delta = (client - listScrollDrag.client) / zoom;
      const offsetDelta = delta * listScrollDrag.scrollRange / listScrollDrag.thumbTravel;
      setListScrollOffset(element, listScrollDrag.offset + offsetDelta, listScrollDrag.horizontal);
      return;
    }
    if (!drag) return;
    const x = Math.round(drag.before.x + (event.clientX - drag.clientX) / zoom);
    const y = Math.round(drag.before.y + (event.clientY - drag.clientY) / zoom);
    const element = findElement(drag.id);
    if (!element) return;
    const local = localPositionFromGlobal(element, x, y);
    if (Math.abs(event.clientX - drag.clientX) >= 4
      || Math.abs(event.clientY - drag.clientY) >= 4) {
      drag.moved = true;
    }
    drag.last = { x, y };
    drag.lastLocal = local;
    drafts.set(draftKeyFor(drag.id), local);
    moveElementTree(drag.id);
    renderInspector();
    renderChangeList();
    notifyDirty();
  }

  function finishDrag() {
    if (listScrollDrag) {
      listScrollDrag = null;
      return;
    }
    if (!drag) return;
    const node = canvasNode(drag.id);
    if (node) node.classList.remove('dragging');
    if (drag.beforeLocal.x !== drag.lastLocal.x || drag.beforeLocal.y !== drag.lastLocal.y) {
      pushHistory(drag.id, drag.beforeLocal, drag.lastLocal);
    }
    if (drag.moved) {
      suppressedRuntimeActionClick = {
        id: drag.id,
        until: performance.now() + 500,
      };
    }
    drag = null;
    updateButtons();
  }

  function onCanvasKeyDown(event) {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    const element = selectedElement();
    if (!canEditPosition(element)) return;
    event.preventDefault();
    const before = positionFor(element.id, element);
    const after = { ...before };
    if (event.key === 'ArrowLeft') after.x -= 1;
    else if (event.key === 'ArrowRight') after.x += 1;
    else if (event.key === 'ArrowUp') after.y -= 1;
    else if (event.key === 'ArrowDown') after.y += 1;
    const beforeLocal = localPositionFor(element.id, element);
    const afterLocal = localPositionFromGlobal(element, after.x, after.y);
    drafts.set(draftKeyFor(element.id), afterLocal);
    pushHistory(element.id, beforeLocal, afterLocal);
    moveElementTree(element.id);
    renderInspector();
    renderChangeList();
    notifyDirty();
  }

  function updateFromInspector() {
    const element = selectedElement();
    if (!canEditPosition(element)) return;
    const x = Number(elements.elementX.value);
    const y = Number(elements.elementY.value);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const beforeLocal = localPositionFor(element.id, element);
    const after = { x: Math.round(x), y: Math.round(y) };
    const afterLocal = localPositionFromGlobal(element, after.x, after.y);
    drafts.set(draftKeyFor(element.id), afterLocal);
    pushHistory(element.id, beforeLocal, afterLocal);
    moveElementTree(element.id);
    renderInspector();
    renderChangeList();
    notifyDirty();
  }

  function updateLocalTextPreviewFromInspector() {
    const element = selectedElement();
    if (!elementSupportsLocalTextPreview(element)) return;
    const value = String(elements.elementLocalPreviewValue.value || '');
    if (value) localTextPreviewValues.set(element.id, value);
    else localTextPreviewValues.delete(element.id);
    renderScene();
    renderInspector();
  }

  function renderInspector() {
    const element = selectedElement();
    syncInspectorVisibility(element);
    elements.emptyInspector.classList.toggle('hidden', Boolean(element));
    elements.elementInspector.classList.toggle('hidden', !element);
    elements.selectionState.textContent = element ? `第 ${element.lineNumber} 行` : '未选择';
    elements.elementSourcePath.textContent = element ? element.sourceFilePath || model.filePath : '';
    if (!element) return;
    const position = positionFor(element.id, element);
    elements.elementToken.textContent = element.token;
    elements.elementDescription.textContent = element.description;
    elements.elementX.value = String(position.x);
    elements.elementY.value = String(position.y);
    const lockedAxis = listArrangementAxis(element);
    elements.elementX.disabled = !canEditPosition(element) || lockedAxis === 'x';
    elements.elementY.disabled = !canEditPosition(element) || lockedAxis === 'y';
    elements.elementX.title = lockedAxis === 'x' ? '横向列表自动排列' : '';
    elements.elementY.title = lockedAxis === 'y' ? '纵向列表自动排列' : '';
    elements.sourceX.textContent = element.x ? String(sourceCoordinate(element, position.x, 'x')) : '--';
    elements.sourceY.textContent = element.y ? String(sourceCoordinate(element, position.y, 'y')) : '--';
    const modes = { absolute: '绝对坐标，不叠加 M2 修正', relative: `相对坐标，已叠加修正 ${model.offsets.memoX}, ${model.offsets.memoY}`, anchored: '996PC 锚点/百分比静态近似布局', flow: '流式布局，无独立坐标', none: '无坐标' };
    elements.coordinateMode.textContent = modes[element.coordinateMode] || element.coordinateMode;
    const localPreviewValue = localTextPreviewValue(element);
    elements.elementText.textContent = localPreviewValue ?? element.text ?? '--';
    const supportsLocalTextPreview = elementSupportsLocalTextPreview(element);
    elements.elementLocalPreview.classList.toggle('hidden', !supportsLocalTextPreview);
    if (supportsLocalTextPreview) {
      const value = localPreviewValue ?? '';
      if (elements.elementLocalPreviewValue.value !== value) {
        elements.elementLocalPreviewValue.value = value;
      }
      elements.elementLocalPreviewState.textContent = localPreviewValue === null
        ? '源码文字无法静态确定；留空显示“预览文字”。输入只改变当前画布，不写源码、不执行 @ 标签。'
        : '本地预览值；仅改变当前画布，不写源码、不执行 @ 标签。留空恢复“预览文字”。';
    } else {
      elements.elementLocalPreviewValue.value = '';
      elements.elementLocalPreviewState.textContent = '';
    }
    elements.assetState.textContent = assetDescription(element);
    const origins = elementOrigins(element);
    elements.elementOrigin.textContent = origins.join('\n');
    elements.originField.classList.toggle('hidden', !origins.length);
    renderElementParameters(element);
    elements.elementWarning.textContent = element.warning || '';
    elements.elementWarning.classList.toggle('hidden', !element.warning);
    elements.patchButton.classList.toggle('hidden', !elementHasMissingAsset(element));
    elements.rawStatement.textContent = element.sourceRange?.original || element.raw;
  }

  function syncInspectorVisibility(element) {
    document.body.classList.toggle('inspector-collapsed', !element && !showCanvasDiagnostics);
  }

  function renderElementParameters(element) {
    elements.elementParameters.textContent = '';
    const parameters = element.parameters || [];
    if (parameters.length === 0) {
      elements.elementParameters.textContent = '无';
      return;
    }
    for (const parameter of parameters) {
      const row = document.createElement('div');
      row.className = 'parameter-row';
      const name = document.createElement('strong');
      name.textContent = parameter.key
        ? `${parameter.key} · ${parameter.name}`
        : `参数${parameter.index || ''} · ${parameter.name}`;
      const value = document.createElement('span');
      value.textContent = parameter.value === '' ? '(空)' : parameter.value;
      value.title = value.textContent;
      row.append(name, value);
      elements.elementParameters.appendChild(row);
    }
  }

  function elementOrigins(element) {
    const results = new Set();
    const item = element.itemPreview;
    const resource = element.assetLayers?.find(layer => layer.role === 'item')?.asset || element.asset;
    const path = [item?.itemIndex != null ? 'IDX ' + item.itemIndex : item?.itemName,
      item?.looks != null ? 'Looks ' + item.looks : '', resource?.archiveLabel].filter(Boolean);
    if (path.length) results.add(path.join(' → '));
    if (item?.message) results.add(item.message);
    if (resource?.status === 'missing' && !resource.blank && resource.message) results.add(resource.message);
    const sources = [...(element.displayValueSources || []), ...(element.textPreview?.fieldSources || [])];
    const variables = currentScene()?.resolvedVariables || [];
    for (const field of sources) {
      if (field.status === 'literal') continue;
      const origin = {'preview-input': '临时输入', 'resolved-static': '静态值',
        'runtime-placeholder': '占位', 'invalid-static': '无效参数'}[field.status];
      for (const name of field.variableNames || []) {
        const variable = variables.find(value => value.name === name);
        const line = variable?.sourceLine ? ` · ${variable.sourceLabel || ''} 第 ${variable.sourceLine} 行` : '';
        results.add(`${name} · ${origin || field.status}${line}`);
      }
      if (!field.variableNames?.length && origin) results.add(`${field.expression} · ${origin}`);
    }
    return [...results];
  }

  function elementHasMissingAsset(element) {
    const missing = asset => asset?.status === 'missing' && !asset.blank;
    return missing(element.asset) || (element.animationFrames || []).some(missing)
      || (element.modelPreview?.layers || []).some(layer => missing(layer.asset))
      || (element.assetLayers || []).some(layer => missing(layer.asset));
  }

  function renderDiagnostics(scene) {
    const warnings = [
      ...(model?.warnings || []),
      ...(scene?.warnings || []),
    ];
    const unsupported = scene?.unsupportedStatements || [];
    elements.sceneWarningsSection.classList.toggle('hidden', warnings.length === 0);
    elements.unsupportedSection.classList.toggle('hidden', unsupported.length === 0);
    renderDiagnosticList(elements.sceneWarnings, warnings, true);
    renderDiagnosticList(elements.unsupportedList, unsupported, false);
  }

  function renderDiagnosticList(container, values, warning) {
    container.textContent = '';
    if (!values.length) return;
    for (const value of values) {
      const row = document.createElement('div');
      row.className = `diagnostic-item${warning ? ' warning' : ''}`;
      if (warning) row.textContent = value;
      else {
        const code = document.createElement('code');
        code.textContent = value;
        row.appendChild(code);
      }
      container.appendChild(row);
    }
  }

  function renderChangeList() {
    const changes = collectChanges();
    elements.changeList.textContent = '';
    elements.changeSection.classList.toggle('hidden', changes.length === 0);
    if (!changes.length) {
      return;
    }
    for (const change of changes) {
      const element = findElement(change.elementId);
      const row = document.createElement('div');
      row.className = 'change-row';
      const label = document.createElement('div');
      const sourcePath = element?.sourceFilePath || model.filePath;
      const sourceName = sourcePath ? sourcePath.split(/[\\/]/).pop() : model.fileName;
      label.textContent = `${sourceName} · ${element?.token || change.elementId} · 第 ${element?.lineNumber || '?'} 行`;
      label.title = sourcePath || '';
      const value = document.createElement('b');
      value.textContent = `${element?.layoutX ?? '?'} , ${element?.layoutY ?? '?'} → ${change.x} , ${change.y}`;
      row.append(label, value);
      elements.changeList.appendChild(row);
    }
  }

  function submit(type) {
    if (!model || conflict) return;
    vscode.postMessage({ type, changes: collectChanges(), previewRevision: lastPreviewRevision });
  }

  function collectChanges() {
    const result = [];
    for (const [key] of drafts.entries()) {
      const element = draftElementFor(key);
      if (!element?.editable || !element.x || !element.y) continue;
      const elementId = element.id;
      // A child dragged back to its old screen position after a parent move
      // still has a different local position and must be committed with it.
      const local = localPositionFor(elementId, element);
      if (local.x === element.localLayoutX && local.y === element.localLayoutY) continue;
      const position = positionFor(elementId, element);
      result.push({ elementId, x: Math.round(position.x), y: Math.round(position.y) });
    }
    return result;
  }

  function pushHistory(id, before, after) {
    if (before.x === after.x && before.y === after.y) return;
    history = history.slice(0, historyIndex);
    history.push({ id: draftKeyFor(id), before: { ...before }, after: { ...after } });
    historyIndex = history.length;
    updateButtons();
  }

  function undo() {
    if (historyIndex <= 0) return;
    const entry = history[--historyIndex];
    setDraftFromHistory(entry.id, entry.before);
  }

  function redo() {
    if (historyIndex >= history.length) return;
    const entry = history[historyIndex++];
    setDraftFromHistory(entry.id, entry.after);
  }

  function setDraftFromHistory(id, position) {
    const element = draftElementFor(id);
    if (!element) return;
    if (position.x === element.localLayoutX && position.y === element.localLayoutY) drafts.delete(id);
    else drafts.set(id, { ...position });
    renderScene();
    renderInspector();
    renderChangeList();
    notifyDirty();
  }

  function notifyDirty() {
    const dirty = collectChanges().length > 0;
    if (dirty !== lastDirtyState) {
      lastDirtyState = dirty;
      vscode.postMessage({ type: 'dirtyChanged', dirty });
    }
    updateButtons();
  }

  function updateButtons() {
    const changeCount = collectChanges().length;
    elements.undoButton.disabled = conflict || historyIndex <= 0;
    elements.redoButton.disabled = conflict || historyIndex >= history.length;
    elements.applyButton.disabled = conflict || !model || isRunMode();
    elements.saveButton.disabled = conflict || !model;
    elements.applyButton.textContent = changeCount ? `应用 (${changeCount})` : '应用';
    elements.saveButton.textContent = changeCount ? `保存 (${changeCount})` : '保存';
  }

  function setZoom(value) {
    zoom = Math.min(2, Math.max(.01, Math.round(value * 100) / 100));
    const { width, height } = canvasNodeBox(elements.dialogCanvas);
    applyCanvasZoom(width, height);
  }

  function fitCanvas() {
    const viewport = elements.canvasViewport;
    const { width, height } = canvasNodeBox(elements.dialogCanvas);
    if (!width || !height) return;
    const css = getComputedStyle(viewport);
    const availableWidth = viewport.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
    const availableHeight = viewport.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom);
    setZoom(Math.floor(100 * Math.min(availableWidth / width, availableHeight / height)) / 100);
    viewport.scrollLeft = viewport.scrollTop = 0;
  }

  function updateCoordinateReadout(event) {
    const rect = elements.dialogCanvas.getBoundingClientRect();
    const canvasX = (event.clientX - rect.left) / zoom - elements.dialogCanvas.clientLeft - canvasInsetX;
    const canvasY = (event.clientY - rect.top) / zoom - elements.dialogCanvas.clientTop - canvasInsetY;
    const origin = mainDialogContentOrigin(currentScene());
    // Odd-sized centered dialogs have a half-pixel logical origin (for
    // example 579px in an 800px canvas => 110.5). Pointer coordinates are
    // integer-quantized by Chromium, so round the local result instead of
    // reporting the preceding source pixel at every such origin.
    const x = Math.round(canvasX - (origin.knownX ? origin.x : 0));
    const y = Math.round(canvasY - (origin.knownY ? origin.y : 0));
    const knownOriginAxes = Number(origin.knownX) + Number(origin.knownY);
    const label = knownOriginAxes === 2
      ? '对话框坐标'
      : knownOriginAxes === 1 ? '部分对话框坐标' : '坐标';
    elements.coordinateReadout.textContent = `${label} ${x}, ${y}`;
  }

  function showConflict(message) {
    conflict = true;
    showBanner(message, 'error');
    updateButtons();
    renderInspector();
  }

  function showBanner(message, type) {
    elements.statusBanner.textContent = message;
    elements.statusBanner.classList.remove('hidden', 'info');
    if (type === 'info') elements.statusBanner.classList.add('info');
    document.body.classList.add('has-banner');
  }

  function hideBanner() {
    elements.statusBanner.classList.add('hidden');
    document.body.classList.remove('has-banner');
  }

  function showToast(message, error) {
    clearTimeout(toastTimer);
    elements.toast.textContent = message;
    elements.toast.style.borderColor = error ? 'var(--danger)' : 'var(--success)';
    elements.toast.classList.remove('hidden');
    toastTimer = setTimeout(() => elements.toast.classList.add('hidden'), 3600);
  }

  function currentScene() {
    return model?.pages?.find(page => page.id === currentPageId) || null;
  }

  function preferredPage() {
    const pages = visiblePages();
    const label = model?.previewNavigation?.activeLabel;
    const byLabel = label && pages.find(page => page.sourceLabel.toUpperCase() === label.toUpperCase());
    if (byLabel || !isRunMode()) return byLabel || pages[0] || null;
    const ordinary = pages.filter(page => !page.executionPreview);
    // A combined comparison is read-only. Open the actionable page first.
    return ordinary.find(page => page.elements.some(element => element.localParameterTarget || element.localPopupInput
      || element.localDoubleClickTarget || element.localControlTarget || element.localCompletionTarget))
      || (ordinary.length > 1 && pages.find(page => page.executionPreview)) || ordinary[0] || pages[0] || null;
  }

  function formatPageConditions(page) {
    const groups = (page?.conditionGroupIds || [])
      .map(id => (model?.conditionGroups || []).find(group => group.id === id))
      .filter(Boolean);
    if (groups.length === 0) return '';
    if (showCanvasDiagnostics) {
      return groups.map(group => {
        const state = previewConditions.get(group.id) ? '满足' : '不满足';
        return `${state} · ${formatConditionsDetailed(group).replace(/\n/g, ' / ')}`;
      }).join('\n');
    }
    return groups.map(group => formatConditions(group).replace(/\n/g, ' / ')).join('\n');
  }

  function formatConditionsDetailed(scene) {
    if (scene.countExpression) return '#IFCOUNT(' + scene.countExpression + ')\n' + (scene.conditions || []).join('\n');
    if (scene.requiredCount === 0) return '#IFCOUNT(0) 直接通过';
    if (scene.requiredCount !== undefined) return `${scene.requiredCount === 1 ? '满足任意一项' : `至少满足 ${scene.requiredCount} 项`}：\n${(scene.conditions || []).join('\n')}`;
    return (scene.conditions || []).map((condition, index) => {
      if (index === 0) return condition;
      const operators = scene.conditionOperators || scene.operators || [];
      return `${operators[index] === 'OR' ? '或' : '且'} ${condition}`;
    }).join('\n');
  }

  function formatConditions(scene) {
    if (scene.countExpression) return '#IFCOUNT(' + scene.countExpression + ')\n' + (scene.conditions || []).join('\n');
    if (scene.requiredCount === 0) return '#IFCOUNT(0) 直接通过';
    if (scene.requiredCount !== undefined) return `${scene.requiredCount === 1 ? '满足任意一项' : `至少满足 ${scene.requiredCount} 项`}：\n${(scene.conditions || []).map(formatConditionCompact).join('\n')}`;
    return (scene.conditions || []).map((condition, index) => {
      const compact = formatConditionCompact(condition);
      if (index === 0) return compact;
      const operators = scene.conditionOperators || scene.operators || [];
      return `${operators[index] === 'OR' ? '或' : '且'} ${compact}`;
    }).join('\n');
  }

  function formatConditionCompact(condition) {
    let source = String(condition || '').trim().replace(/\s+/g, ' ');
    let negated = false;
    while (/^NOT\s+/i.test(source)) {
      negated = !negated;
      source = source.replace(/^NOT\s+/i, '');
    }
    const flag = source.match(/^CHECK\s+(\[\d+\])\s+([01])$/i);
    if (flag) {
      const enabled = (flag[2] === '1') !== negated;
      return `${flag[1]} = ${enabled ? '开' : '关'}`;
    }
    const comparison = source.match(/^(EQUAL|LARGE|SMALL)\s+(\S+)\s+(.+)$/i);
    if (comparison) {
      const operator = comparison[1].toUpperCase();
      const symbols = negated
        ? { EQUAL: '≠', LARGE: '≤', SMALL: '≥' }
        : { EQUAL: '=', LARGE: '>', SMALL: '<' };
      return `${comparison[2]} ${symbols[operator]} ${comparison[3]}`;
    }
    const textComparison = source.match(/^(COMPARETEXT|CHECKCONTAINSTEXT)\s+(\S+)\s+(.+)$/i);
    if (textComparison) {
      const contains = textComparison[1].toUpperCase() === 'CHECKCONTAINSTEXT';
      const operator = contains
        ? (negated ? '不含' : '包含')
        : (negated ? '≠' : '=');
      return `${textComparison[2]} ${operator} ${textComparison[3]}`;
    }
    const checkVar = source.match(/^CHECKVAR\s+(\S+)\s+(\S+)\s+(=|==|!=|<>|>=|<=|>|<|\?)\s+(.+)$/i);
    if (checkVar) {
      const expression = `${checkVar[1]}(${checkVar[2]}) ${checkVar[3]} ${checkVar[4]}`;
      return negated ? `非 (${expression})` : expression;
    }
    const job = source.match(/^CHECKJOB\s+(warrior|wizard|taoist)$/i);
    if (job) {
      const labels = { warrior: '战士', wizard: '法师', taoist: '道士' };
      return `职业 ${negated ? '≠' : '='} ${labels[job[1].toLowerCase()]}`;
    }
    const nameList = source.match(/^CHECKNAMELIST\s+(.+)$/i);
    if (nameList) {
      const normalized = nameList[1].replace(/^"|"$/g, '').replace(/\\/g, '/');
      const file = normalized.split('/').pop() || '名单';
      return `${compactPreviewText(file, 18)} = ${negated ? '不在' : '在内'}`;
    }
    const title = source.match(/^CHECKTITLE\s+(.+)$/i);
    if (title) return `${title[1].replace(/^"|"$/g, '')} = ${negated ? '未拥有' : '拥有'}`;
    const worn = source.match(/^CHECKITEMW\s+(.+?)(?:\s+1)?$/i);
    if (worn) return `${worn[1].replace(/^"|"$/g, '')} = ${negated ? '未穿戴' : '穿戴'}`;
    const alias = source.match(/^(CHECKLEVEL|CHECKGOLD|CHECKPKPOINT)\s+(.+)$/i);
    if (alias) {
      const names = { CHECKLEVEL: '等级', CHECKGOLD: '金币', CHECKPKPOINT: 'PK值' };
      return `${names[alias[1].toUpperCase()]} ${negated ? '<' : '≥'} ${alias[2]}`;
    }
    const extendedAlias = source.match(/^(CHECKLEVELEX|CHECKGAMEGOLD|CHECKGAMEPOINT|CHECKGAMEDIAMOND|CHECKGAMEGIRD|CHECKCREDITPOINT)\s+(=|==|!=|<>|>=|<=|>|<|\?)\s+(.+)$/i);
    if (extendedAlias) {
      const names = {
        CHECKLEVELEX: '等级', CHECKGAMEGOLD: '元宝', CHECKGAMEPOINT: '积分',
        CHECKGAMEDIAMOND: '金刚石', CHECKGAMEGIRD: '灵符', CHECKCREDITPOINT: '声望',
      };
      const expression = `${names[extendedAlias[1].toUpperCase()]} ${extendedAlias[2]} ${extendedAlias[3]}`;
      return negated ? `非 (${expression})` : expression;
    }
    const rangeAlias = source.match(/^(CHECKHP|CHECKMP)\s+(=|==|!=|<>|>=|<=|>|<|\?)\s+(\S+)\s+(=|==|!=|<>|>=|<=|>|<|\?)\s+(.+)$/i);
    if (rangeAlias) {
      const name = rangeAlias[1].toUpperCase() === 'CHECKHP' ? 'HP' : 'MP';
      const expression = `${name} ${rangeAlias[2]} ${rangeAlias[3]} 且 ${rangeAlias[4]} ${rangeAlias[5]}`;
      return negated ? `非 (${expression})` : expression;
    }
    const collection = source.match(/^(CHECKVARINLIST|CHECKINDICT|CHECKLISTALLDIGIT|CHECKDICTALLDIGIT)\s+(\S+)(?:\s+(.+))?$/i);
    if (collection) {
      const command = collection[1].toUpperCase();
      const tail = collection[3] || '';
      let expression;
      if (command === 'CHECKVARINLIST') expression = `${collection[2]} 含 ${tail}`;
      else if (command === 'CHECKINDICT') {
        const parts = tail.split(/\s+/);
        const mode = parts.at(-1);
        const operand = (mode === '0' || mode === '1' ? parts.slice(0, -1) : parts).join(' ');
        expression = `${collection[2]} ${mode === '1' ? '含值' : '有键'} ${operand}`;
      } else expression = `${collection[2]} 全数字`;
      return negated ? `非 (${expression})` : expression;
    }
    if (/<\$|\$STR\s*\(/i.test(source)) {
      return `${source.split(' ')[0] || '条件'} …`;
    }
    return compactPreviewText(negated ? `非 ${source}` : source, 38);
  }

  function compactPreviewText(value, maximum) {
    const text = String(value || '');
    return text.length > maximum ? `${text.slice(0, Math.max(1, maximum - 1))}…` : text;
  }

  function selectedElement() {
    return findElement(selectedElementId);
  }

  function findElement(id) {
    if (!model || !id) return null;
    const active = currentScene();
    const activeBinding = coordinateBindingElements(active).find(element => element.id === id);
    if (activeBinding) return activeBinding;
    for (const scene of model.scenes || []) {
      const found = (scene.elements || []).find(element => element.id === id);
      if (found) return found;
      const binding = coordinateBindingElements(scene).find(element => element.id === id);
      if (binding) return binding;
    }
    return null;
  }

  function positionFor(id, element) {
    return positionForElement(element, new Set());
  }

  function positionForElement(element, resolving) {
    if (resolving.has(element.id)) return { x: element.layoutX, y: element.layoutY };
    resolving.add(element.id);
    const local = localPositionFor(element.id, element);
    const parent = element.parentElementId ? findElement(element.parentElementId) : null;
    const parentPosition = parent ? positionForElement(parent, resolving) : null;
    resolving.delete(element.id);
    return {
      x: local.x + (parentPosition?.x || 0),
      y: local.y + (parentPosition?.y || 0),
    };
  }

  function localPositionFor(id, element) {
    const key = draftKeyFor(id);
    const draft = drafts.get(key);
    const base = {
      x: Number.isFinite(element.localLayoutX) ? element.localLayoutX : element.layoutX,
      y: Number.isFinite(element.localLayoutY) ? element.localLayoutY : element.layoutY,
    };
    const owner = templateDraftOwners.get(key);
    if (draft && owner) return {
      x: base.x + draft.x - owner.localLayoutX,
      y: base.y + draft.y - owner.localLayoutY,
    };
    return draft || base;
  }

  function rebuildTemplateDraftGroups() {
    templateDraftKeys = new Map();
    templateDraftOwners = new Map();
    const groups = new Map();
    for (const element of (model?.scenes || []).flatMap(scene => scene.elements || [])) {
      if (!element.sourceTemplateId || !element.x || !element.y
        || (element.sourceUri && element.sourceUri !== model.uri)
        || (element.sourceFilePath && element.sourceFilePath !== model.filePath)) continue;
      const key = JSON.stringify(['say-template', model.uri, model.engine, model.functionLabel,
        model.documentVersion, element.sourceTemplateId]);
      if (!groups.has(key)) groups.set(key, new Map());
      groups.get(key).set(element.id, element);
    }
    for (const [key, members] of groups) {
      const owners = [...members.values()].filter(element => element.editable);
      if (owners.length !== 1) continue;
      templateDraftOwners.set(key, owners[0]);
      for (const id of members.keys()) templateDraftKeys.set(id, key);
    }
  }

  function draftKeyFor(id) {
    return templateDraftKeys.get(id) || id;
  }

  function draftElementFor(key) {
    return templateDraftOwners.get(key) || findElement(key);
  }

  function canEditPosition(element) {
    return Boolean(element?.editable && !conflict && !isRunMode() && !isLayerLocked(element.id));
  }

  function listArrangementAxis(element) {
    const list = element.parentElementId ? findElement(element.parentElementId)?.containerPreview : null;
    if (list?.variant !== 'list' || list.direction === 'both') return null;
    return list.direction === 'horizontal' ? 'x' : 'y';
  }

  function localPositionFromGlobal(element, x, y) {
    const parent = element.parentElementId ? findElement(element.parentElementId) : null;
    const parentPosition = parent ? positionFor(parent.id, parent) : null;
    const lockedAxis = listArrangementAxis(element);
    return {
      x: lockedAxis === 'x' ? element.localLayoutX : Math.round(x - (parentPosition?.x || 0)),
      y: lockedAxis === 'y' ? element.localLayoutY : Math.round(y - (parentPosition?.y || 0)),
    };
  }

  function sourceCoordinate(element, displayValue, axis) {
    if (element.imagePreview?.background
      && Number.isInteger(element.imagePreview.showPosition)) {
      const coordinate = axis === 'x' ? element.x : element.y;
      return coordinate ? coordinate.sourceValue : '--';
    }
    if (element.coordinateMode === 'anchored' || listArrangementAxis(element) === axis) {
      const coordinate = axis === 'x' ? element.x : element.y;
      return coordinate ? coordinate.sourceValue : '--';
    }
    const parent = element.parentElementId ? findElement(element.parentElementId) : null;
    const parentPosition = parent ? positionFor(parent.id, parent) : null;
    const localDisplayValue = displayValue - (parentPosition
      ? (axis === 'x' ? parentPosition.x : parentPosition.y)
      : 0);
    const relativeOffset = element.coordinateMode === 'relative' && !parent
      ? (axis === 'x' ? model.offsets.memoX : model.offsets.memoY)
      : 0;
    const sourceBias = axis === 'x'
      ? (element.sourceCoordinateBiasX || 0)
      : (element.sourceCoordinateBiasY || 0);
    return Math.round(localDisplayValue - relativeOffset + sourceBias);
  }

  function assetDescription(element) {
    const asset = element.asset;
    const layers = element.assetLayers || [];
    const descriptions = layers.map(layer => {
      const labels = {
        background: '底图', item: '物品', progress: '进度图', scrollbar: '滚动条',
        hover: '悬停图', pressed: '按下图', thumb: '滑块球', selected: '选中图',
        arrow: '箭头图', 'list-background': '列表底图',
        'scroll-start': '首箭头正常图', 'scroll-start-hover': '首箭头悬停图',
        'scroll-start-pressed': '首箭头按下图', 'scroll-thumb': '滚动滑块正常图',
        'scroll-thumb-hover': '滚动滑块悬停图', 'scroll-thumb-pressed': '滚动滑块按下图',
        'scroll-end': '尾箭头正常图', 'scroll-end-hover': '尾箭头悬停图',
        'scroll-end-pressed': '尾箭头按下图',
      };
      const preview = layer.asset;
      if (!preview) return `${labels[layer.role] || layer.role}: 等待解析`;
      if (preview.status === 'ready') {
        return `${labels[layer.role] || layer.role}: ${preview.archiveLabel || '已就绪'} · ${preview.width || '?'}×${preview.height || '?'}`;
      }
      return `${labels[layer.role] || layer.role}: ${preview.archiveLabel ? `${preview.archiveLabel} · ` : ''}${preview.message || preview.status}`;
    });
    for (const layer of element.modelPreview?.layers || []) {
      const preview = layer.asset;
      if (!preview) {
        descriptions.push(`${layer.label}: 等待解析`);
      } else if (preview.status === 'ready') {
        descriptions.push(
          `${layer.label}: ${preview.archiveLabel || '已就绪'} · ${preview.width || '?'}×${preview.height || '?'}`
        );
      } else {
        descriptions.push(
          `${layer.label}: ${preview.archiveLabel ? `${preview.archiveLabel} · ` : ''}${preview.message || preview.status}`
        );
      }
    }
    if (element.animationPreview) {
      const animation = element.animationPreview;
      const slots = element.animationFrames || [];
      const ready = slots.filter(frame => frame?.status === 'ready').length;
      const blank = slots.filter(frame => frame?.blank).length;
      const missing = Math.max(0, slots.length - ready - blank);
      const details = [
        `动画: ${ready}/${animation.frameCount} 帧${blank ? ' · 透明 ' + blank : ''}${missing ? `（缺 ${missing}，保留时间槽）` : ''}`,
        animation.intervalMs === animation.previewIntervalMs
          ? `${animation.intervalMs}ms`
          : `源码 ${animation.intervalMs}ms / 预览 ${animation.previewIntervalMs}ms`,
        animation.repeatCount === undefined || Number(animation.repeatCount) === 0
          ? '循环' : `${animation.repeatCount} 次`,
        animation.drawMode !== undefined ? `M=${animation.drawMode}` : '',
        animation.repairMode !== undefined ? `R=${animation.repairMode}` : '',
        Number(animation.scale) > 0 ? `scale=${animation.scale}` : '',
        animation.finishFrame !== undefined ? `finishframe=${animation.finishFrame}（基数未知）` : '',
        animation.finishHide !== undefined ? `finishhide=${Number(animation.finishHide)}` : '',
        animation.slowCount !== undefined ? `slowcount=${animation.slowCount}（算法未知）` : '',
        animation.caption ? `标题/备注=${animation.caption}` : '',
        animation.submitIds ? `P=${animation.submitIds}` : '',
      ].filter(Boolean);
      descriptions.push(details.join(' · '));
    }
    if (element.progressPreview?.frameCount) {
      const slots = element.animationFrames || [];
      const ready = slots.filter(frame => frame?.status === 'ready').length;
      const blank = slots.filter(frame => frame?.blank).length;
      const missing = Math.max(0, slots.length - ready - blank);
      descriptions.push(
        `进度动画: ${ready}/${element.progressPreview.frameCount} 帧`
        + (blank ? ` · 透明 ${blank}` : '')
        + (missing ? `（缺 ${missing}，保留时间槽）` : '')
        + ` · 间隔参数 ${element.progressPreview.frameInterval ?? '?'}`
      );
    }
    if (element.itemPreview?.message) descriptions.push(element.itemPreview.message);
    if (!element.assetRef && element.monsterPreview?.message) {
      descriptions.push(element.monsterPreview.message);
    }
    if (descriptions.length > 0) return descriptions.join('；');
    if (!element.assetRef) return '此语句没有可直接解析的图片素材';
    if (!asset) return '等待素材解析';
    if (asset.status === 'ready') return `${asset.archiveLabel || '素材已就绪'} · ${asset.width || '?'}×${asset.height || '?'}`;
    return `${asset.archiveLabel ? `${asset.archiveLabel} · ` : ''}${asset.message || asset.status}`;
  }

  function canvasNode(id) {
    return elements.dialogCanvas.querySelector(`[data-element-id="${cssEscape(id)}"]`);
  }

  function coordinateBindingVisualPosition(element, scene) {
    const position = positionFor(element.id, element);
    if (element.coordinateTargetKind === 'adddlg-content-origin') {
      const windowPreview = scene?.addDlgWindow;
      const windowTarget = coordinateBindingElement(
        windowPreview?.windowOriginBinding,
        windowPreview
      );
      const windowPosition = windowTarget
        ? positionFor(windowTarget.id, windowTarget)
        : coordinateBindingPosition(undefined, windowPreview?.windowX, windowPreview?.windowY);
      return {
        x: windowPosition.x + position.x,
        y: windowPosition.y + position.y,
      };
    }
    if (element.coordinateTargetKind === 'dialog-background-offset') {
      const geometry = dialogBackgroundGeometry(scene?.background || element.coordinateBindingOwner);
      return { x: geometry.left, y: geometry.top };
    }
    return position;
  }

  function syncCoordinateBindingGeometry(scene) {
    if (!scene) return;
    if (scene.background) {
      const geometry = dialogBackgroundGeometry(scene.background);
      const background = elements.dialogCanvas.querySelector('.dialog-background-preview');
      if (background) {
        background.style.left = `${geometry.left}px`;
        background.style.top = `${geometry.top}px`;
        background.dataset.backgroundOffsetX = String(geometry.offset.x);
        background.dataset.backgroundOffsetY = String(geometry.offset.y);
      }
      if (!scene.addDlgWindow) {
        for (const element of scene.elements || []) moveCanvasNode(element, scene);
      }
    }

    const preview = scene.addDlgWindow;
    if (preview) {
      const windowOrigin = coordinateBindingPosition(
        preview.windowOriginBinding,
        preview.windowX,
        preview.windowY
      );
      const contentOrigin = coordinateBindingPosition(
        preview.contentOriginBinding,
        preview.textOffsetX,
        preview.textOffsetY
      );
      const panel = elements.dialogCanvas.querySelector(
        `.adddlg-window[data-adddlg-window-id="${cssEscape(preview.id || '')}"]`
      );
      if (panel) {
        panel.style.left = `${windowOrigin.x}px`;
        panel.style.top = `${windowOrigin.y}px`;
        const marker = panel.querySelector('.adddlg-content-origin');
        if (marker) {
          marker.style.left = `${contentOrigin.x}px`;
          marker.style.top = `${contentOrigin.y}px`;
        }
      }
      for (const element of scene.elements || []) {
        moveCanvasNode(element, scene);
      }
    }

    for (const target of coordinateBindingElements(scene)) {
      const node = canvasNode(target.id);
      if (!node) continue;
      const position = coordinateBindingVisualPosition(target, scene);
      node.style.left = `${position.x}px`;
      node.style.top = `${position.y}px`;
    }
  }

  function moveCanvasNode(element, scene) {
    const node = canvasNode(element.id);
    if (!node) return;
    const position = sceneElementVisualPosition(element, scene);
    const box = elementCanvasBox(componentWithImages(element), position);
    node.style.left = `${box.x}px`;
    node.style.top = `${box.y}px`;
    if (element.parentElementId) applyListViewportClip(element, node, canvasNodeBox(node), scene);
  }

  function moveElementTree(rootId) {
    const scene = currentScene();
    const target = findElement(rootId);
    if (target?.coordinateBinding) {
      syncCoordinateBindingGeometry(scene);
      resizeCanvasToContents();
      return;
    }
    const roots = new Set([rootId, ...(scene?.elements || [])
      .filter(element => draftKeyFor(element.id) === draftKeyFor(rootId)).map(element => element.id)]);
    for (const element of scene?.elements || []) {
      if (!roots.has(element.id) && !isDescendantOf(element, roots)) continue;
      moveCanvasNode(element, scene);
    }
    resizeCanvasToContents();
  }

  function isDescendantOf(element, ancestorIds) {
    const visited = new Set();
    let current = element;
    while (current?.parentElementId && !visited.has(current.parentElementId)) {
      if (ancestorIds.has(current.parentElementId)) return true;
      visited.add(current.parentElementId);
      current = findElement(current.parentElementId);
    }
    return false;
  }

  function cssEscape(value) {
    if (window.CSS?.escape) return window.CSS.escape(value);
    return String(value).replace(/["\\]/g, '\\$&');
  }
})();
