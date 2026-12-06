import { createAircraftState, stepFlightPhysics } from './sim/flightPhysics.js';
import { computeAutopilotInput } from './sim/autopilot.js';
import { createCombatState, getActiveObjectiveTarget, stepCombat } from './sim/combat.js';
import { SceneManager } from './render/sceneManager.js';
import { HudRenderer } from './render/hudCanvas.js';
import { SoundEngine } from './audio/soundEngine.js';
import { InputManager } from './input/inputManager.js';

const BEST_SCORE_KEY = 'sky_falcon_kfx_best_score_v1';

const CAMERA_LABELS = {
  chase: '시점: 3인칭',
  cockpit: '시점: 조종석',
  far: '시점: 원거리'
};

function loadBestScore() {
  try {
    return Math.max(0, Number(localStorage.getItem(BEST_SCORE_KEY)) || 0);
  } catch {
    return 0;
  }
}

function saveBestScore(score) {
  try {
    const prev = loadBestScore();
    const next = Math.max(prev, Math.floor(score));
    localStorage.setItem(BEST_SCORE_KEY, String(next));
    return next;
  } catch {
    return Math.floor(score);
  }
}

class SkyFalconGame {
  constructor() {
    this.els = {
      gameCanvas: document.getElementById('game-canvas'),
      hudCanvas: document.getElementById('hud-canvas'),
      hudUi: document.getElementById('hud-ui'),
      hudHeaderStack: document.querySelector('.hud-header-stack'),
      missionCard: document.querySelector('.mission-card'),
      topActions: document.querySelector('.top-actions'),
      hudBanners: document.querySelector('.hud-banners'),
      controlsLayer: document.querySelector('.controls-layer'),
      startScreen: document.getElementById('start-screen'),
      pauseScreen: document.getElementById('pause-screen'),
      gameoverScreen: document.getElementById('gameover-screen'),

      stageBadge: document.getElementById('stage-badge'),
      missionTitle: document.getElementById('mission-title'),
      missionSub: document.getElementById('mission-sub'),
      hudScore: document.getElementById('hud-score'),
      hudHp: document.getElementById('hud-hp'),
      hudHpBar: document.getElementById('hud-hp-bar'),
      hudCombo: document.getElementById('hud-combo'),
      alertBanner: document.getElementById('alert-banner'),
      autopilotBanner: document.getElementById('autopilot-banner'),

      btnAutopilot: document.getElementById('btn-autopilot'),
      autopilotLabel: document.getElementById('autopilot-label'),
      btnCamera: document.getElementById('btn-camera'),
      btnGyro: document.getElementById('btn-gyro'),
      btnMute: document.getElementById('btn-mute'),
      btnPause: document.getElementById('btn-pause'),

      throttleSlider: document.getElementById('throttle-slider'),
      throttleVal: document.getElementById('throttle-val'),
      joystickZone: document.getElementById('joystick-zone'),
      joystickKnob: document.getElementById('joystick-knob'),
      dirHintUp: document.getElementById('dir-hint-up'),
      dirHintDown: document.getElementById('dir-hint-down'),
      boostBar: document.getElementById('boost-bar'),
      btnBoost: document.getElementById('btn-boost'),
      btnMissile: document.getElementById('btn-missile'),
      missileCount: document.getElementById('missile-count'),
      btnCannon: document.getElementById('btn-cannon'),

      modeChoices: document.getElementById('mode-choices'),
      assistChoices: document.getElementById('assist-choices'),
      optStartAutopilot: document.getElementById('opt-start-autopilot'),
      optInvertPitch: document.getElementById('opt-invert-pitch'),
      pauseInvertPitch: document.getElementById('pause-invert-pitch'),
      startBestScore: document.getElementById('start-best-score'),
      btnStart: document.getElementById('btn-start'),

      btnResume: document.getElementById('btn-resume'),
      btnRestartPause: document.getElementById('btn-restart-pause'),
      btnToMenu: document.getElementById('btn-to-menu'),

      gameoverTitle: document.getElementById('gameover-title'),
      gameoverReason: document.getElementById('gameover-reason'),
      resScore: document.getElementById('res-score'),
      resKills: document.getElementById('res-kills'),
      resRings: document.getElementById('res-rings'),
      resBest: document.getElementById('res-best'),
      btnRetry: document.getElementById('btn-retry'),
      btnGameoverMenu: document.getElementById('btn-gameover-menu')
    };

    this.sceneManager = new SceneManager(this.els.gameCanvas);
    this.hudRenderer = new HudRenderer(this.els.hudCanvas);
    this.sound = new SoundEngine();
    this.input = new InputManager({
      joystickZone: this.els.joystickZone,
      joystickKnob: this.els.joystickKnob,
      throttleSlider: this.els.throttleSlider,
      btnCannon: this.els.btnCannon,
      btnMissile: this.els.btnMissile,
      btnBoost: this.els.btnBoost
    });

    this.phase = 'menu'; // 'menu' | 'playing' | 'paused' | 'gameover'
    this.selectedMode = 'mission';
    this.selectedAssist = 'easy';
    this.autopilotEnabled = false;
    this.patrolIndex = 0;

    this.aircraft = createAircraftState();
    this.combat = createCombatState('mission');

    this.bannerTimer = 0;
    this.warningSoundCooldown = 0;
    this.frameCount = 0;
    this.lastTime = performance.now();

    this._bindUI();
    this._refreshBestScore();

    const handleViewportResize = () => {
      this.sceneManager.resize();
      this.hudRenderer.resize();
      this.input.recalibrateGyro();
    };
    window.addEventListener('resize', handleViewportResize);
    window.addEventListener('orientationchange', handleViewportResize);
    window.visualViewport?.addEventListener('resize', handleViewportResize);

    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.phase === 'playing') {
        this.pauseGame();
      }
    });

    // 테스트 및 상태 진단용 읽기 인터페이스
    window.__SKY_FALCON__ = {
      getState: () => ({
        phase: this.phase,
        mode: this.selectedMode,
        assist: this.selectedAssist,
        autopilot: this.autopilotEnabled,
        cameraMode: this.sceneManager.cameraMode,
        frameCount: this.frameCount,
        score: this.combat.score,
        stage: this.combat.stage,
        missileCooldown: Number(this.combat.missileCooldown.toFixed(2)),
        hp: this.aircraft.hp,
        alive: this.aircraft.alive,
        telemetry: { ...this.aircraft.telemetry },
        mach: Number(this.aircraft.mach.toFixed(2)),
        warnings: { ...this.aircraft.warnings },
        inputState: {
          touchCannon: this.input.touchCannon,
          touchBoost: this.input.touchBoost,
          gyroEnabled: this.input.gyroEnabled,
          invertPitch: this.input.invertPitch
        },
        hudCanvasLayout: { ...this.hudRenderer.lastLayout },
        sceneStats: {
          enemies: this.sceneManager.enemyMeshes.size,
          rings: this.sceneManager.ringMeshes.size,
          explosions: this.sceneManager.explosions.length,
          smoke: this.sceneManager.smokeParticles.length
        }
      })
    };

    this._loop = this._loop.bind(this);
    requestAnimationFrame(this._loop);
  }

  _bindUI() {
    // 비행 모드 선택
    this.els.modeChoices.addEventListener('click', (e) => {
      const btn = e.target.closest('.choice-btn');
      if (!btn) return;
      this.selectedMode = btn.dataset.mode;
      this.els.modeChoices.querySelectorAll('.choice-btn').forEach((b) => b.classList.toggle('active', b === btn));
    });

    // 난이도 / 서포트 선택
    this.els.assistChoices.addEventListener('click', (e) => {
      const btn = e.target.closest('.choice-btn');
      if (!btn) return;
      this.selectedAssist = btn.dataset.assist;
      this.els.assistChoices.querySelectorAll('.choice-btn').forEach((b) => b.classList.toggle('active', b === btn));
    });

    // 상하 반전 동기화 (+ 조이스틱 상/하 안내 라벨 실시간 반영)
    const syncInvert = (checked) => {
      this.input.invertPitch = checked;
      this.els.optInvertPitch.checked = checked;
      this.els.pauseInvertPitch.checked = checked;
      if (this.els.dirHintUp && this.els.dirHintDown) {
        this.els.dirHintUp.textContent = checked ? '하강' : '상승';
        this.els.dirHintDown.textContent = checked ? '상승' : '하강';
      }
    };
    this.els.optInvertPitch.addEventListener('change', (e) => syncInvert(e.target.checked));
    this.els.pauseInvertPitch.addEventListener('change', (e) => syncInvert(e.target.checked));

    // 출격 시작
    this.els.btnStart.addEventListener('click', () => {
      this.sound.unlock();
      this.startGame();
    });

    // HUD 상단 액션 버튼 (클릭 후 포커스 해제로 Enter/Space 비행 조작 충돌 방지)
    this.els.btnAutopilot.addEventListener('click', (e) => {
      e.currentTarget.blur();
      this.sound.unlock();
      this.toggleAutopilot();
    });

    this.els.btnCamera.addEventListener('click', (e) => {
      e.currentTarget.blur();
      this.sound.unlock();
      this.cycleCamera();
    });

    this.els.btnGyro.addEventListener('click', async (e) => {
      e.currentTarget.blur();
      this.sound.unlock();
      const result = await this.input.toggleGyro();
      const active = Boolean(result.enabled);
      this.els.btnGyro.textContent = active ? '기울기 ON' : '기울기 OFF';
      this.els.btnGyro.setAttribute('aria-pressed', String(active));
      this.els.btnGyro.classList.toggle('active', active);
      if (active) {
        this.showBanner('스마트폰 기울기 조종 활성화!', 'success', 2.0);
      } else if (result.reason === 'denied') {
        this.showBanner('기울기 센서 권한이 거부되었습니다 (조이스틱 사용)', 'warn', 2.4);
      } else if (result.reason === 'unsupported') {
        this.showBanner('이 기기는 기울기 센서를 지원하지 않습니다', 'warn', 2.2);
      } else {
        this.showBanner('기울기 조종 해제 (조이스틱 사용)', 'success', 2.0);
      }
    });

    this.els.btnMute.addEventListener('click', (e) => {
      e.currentTarget.blur();
      this.sound.unlock();
      const muted = this.sound.toggleMute();
      this.els.btnMute.textContent = muted ? '🔇' : '🔊';
    });

    this.els.btnPause.addEventListener('click', (e) => {
      e.currentTarget.blur();
      if (this.phase === 'playing') this.pauseGame();
    });

    // 일시정지 / 종료 모달 버튼
    this.els.btnResume.addEventListener('click', () => this.resumeGame());
    this.els.btnRestartPause.addEventListener('click', () => this.startGame());
    this.els.btnToMenu.addEventListener('click', () => this.returnToMenu());
    this.els.btnRetry.addEventListener('click', () => this.startGame());
    this.els.btnGameoverMenu.addEventListener('click', () => this.returnToMenu());

    // 키보드 단축키 콜백 연결
    this.input.callbacks.isPlaying = () => this.phase === 'playing';
    this.input.callbacks.onUserGesture = () => this.sound.unlock();
    this.input.callbacks.onToggleAutopilot = () => {
      if (this.phase === 'playing') this.toggleAutopilot();
    };
    this.input.callbacks.onCycleCamera = () => {
      if (this.phase === 'playing') this.cycleCamera();
    };
    this.input.callbacks.onTogglePause = () => {
      if (this.phase === 'playing') this.pauseGame();
      else if (this.phase === 'paused') this.resumeGame();
    };
  }

  _refreshBestScore() {
    this.els.startBestScore.textContent = loadBestScore().toLocaleString();
  }

  startGame() {
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    this.input.reset();
    this.input.recalibrateGyro();
    this.aircraft = createAircraftState();
    this.combat = createCombatState(this.selectedMode);
    this.sceneManager.resetForSortie(this.aircraft);
    this.sceneManager.setCameraMode('chase');
    this.els.btnCamera.textContent = CAMERA_LABELS.chase;

    this.input.setThrottle(0.62);
    this.patrolIndex = 0;

    this.setAutopilot(this.els.optStartAutopilot.checked);

    this.phase = 'playing';
    this.els.startScreen.classList.add('hidden');
    this.els.pauseScreen.classList.add('hidden');
    this.els.gameoverScreen.classList.add('hidden');
    this.els.hudUi.classList.remove('hidden');

    this.showBanner(
      this.selectedMode === 'free' ? '✈ 자유 비행 출격! 하늘을 즐기세요!' : `✈ ${this.combat.stageTitle}`,
      'success',
      2.6
    );
  }

  pauseGame() {
    if (this.phase !== 'playing') return;
    this.input.reset();
    this.phase = 'paused';
    this.els.pauseScreen.classList.remove('hidden');
  }

  resumeGame() {
    if (this.phase !== 'paused') return;
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    this.input.reset();
    this.input.recalibrateGyro();
    this.phase = 'playing';
    this.lastTime = performance.now();
    this.els.pauseScreen.classList.add('hidden');
  }

  returnToMenu() {
    this.input.reset();
    this.phase = 'menu';
    this.aircraft = createAircraftState();
    this.combat = createCombatState('free');
    this.sceneManager.resetForSortie(this.aircraft);
    this.sceneManager.setCameraMode('chase');
    this.els.hudUi.classList.add('hidden');
    this.els.pauseScreen.classList.add('hidden');
    this.els.gameoverScreen.classList.add('hidden');
    this.els.startScreen.classList.remove('hidden');
    this._refreshBestScore();
  }

  triggerGameOver(reasonText) {
    this.input.reset();
    this.phase = 'gameover';
    this._syncDomHud(null, '');
    this.hudRenderer.ctx.clearRect(0, 0, this.hudRenderer.width, this.hudRenderer.height);
    const best = saveBestScore(this.combat.score);
    this.els.gameoverTitle.textContent = '비행 종료';
    this.els.gameoverReason.textContent = reasonText;
    this.els.resScore.textContent = this.combat.score.toLocaleString();
    this.els.resKills.textContent = String(this.combat.kills);
    this.els.resRings.textContent = String(this.combat.ringsPassed);
    this.els.resBest.textContent = best.toLocaleString();
    this.els.gameoverScreen.classList.remove('hidden');
    this.sceneManager.spawnExplosion(this.aircraft.position, 2.2);
    this.sound.playExplosion(true);
  }

  setAutopilot(enabled) {
    this.autopilotEnabled = Boolean(enabled);
    this.els.btnAutopilot.classList.toggle('active', this.autopilotEnabled);
    this.els.btnAutopilot.setAttribute('aria-pressed', String(this.autopilotEnabled));
    this.els.autopilotLabel.textContent = this.autopilotEnabled ? '자동비행 ON' : '자동비행 OFF';
    this.els.autopilotBanner.classList.toggle('hidden', !this.autopilotEnabled);
  }

  toggleAutopilot() {
    this.setAutopilot(!this.autopilotEnabled);
    this.showBanner(
      this.autopilotEnabled ? '✈ 자동 운전 서포트 ON — 목표를 향해 자동 비행합니다' : '수동 조종으로 전환되었습니다',
      'success',
      2.0
    );
  }

  cycleCamera() {
    const mode = this.sceneManager.cycleCameraMode();
    this.els.btnCamera.textContent = CAMERA_LABELS[mode] || '시점 전환';
  }

  showBanner(text, kind = 'success', duration = 2.2) {
    this.els.alertBanner.textContent = text;
    this.els.alertBanner.className = `alert-banner ${kind}`;
    this.bannerTimer = duration;
  }

  _processEvents() {
    for (let i = 0; i < this.combat.events.length; i++) {
      const ev = this.combat.events[i];
      if (ev.type === 'cannon_fired') {
        this.sound.playCannon();
      } else if (ev.type === 'missile_fired') {
        this.sound.playMissile();
        this.sceneManager.addShake(0.28);
      } else if (ev.type === 'ring_passed') {
        this.sound.playRingPass();
        this.showBanner('✨ 스카이 링 통과! 부스터 충전!', 'success', 1.4);
      } else if (ev.type === 'enemy_hit') {
        this.sceneManager.spawnExplosion(ev.position, 0.45);
      } else if (ev.type === 'enemy_destroyed') {
        const big = ev.kind === 'flagship';
        this.sceneManager.spawnExplosion(ev.position, big ? 2.8 : 1.35);
        this.sceneManager.addShake(big ? 1.1 : 0.45);
        this.sound.playExplosion(big);
        this.showBanner(`💥 ${ev.name} 격추!`, 'success', 1.7);
      } else if (ev.type === 'player_hit') {
        this.hudRenderer.triggerDamageFlash();
        this.sceneManager.addShake(0.6);
        this.sound.playHit();
      } else if (ev.type === 'stage_clear') {
        this.sound.playStageClear();
        this.showBanner(`🏆 ${ev.stage}단계 클리어! 다음 임무 준비 중...`, 'success', 2.5);
      }
    }

    if (this.aircraft.sonicBoomTriggered) {
      this.sound.playSonicBoom();
      this.hudRenderer.triggerSonicFlash();
    }
  }

  _syncDomHud(activeTarget, autopilotStatus) {
    this.els.stageBadge.textContent = this.combat.mode === 'free' ? '자유 비행' : `${this.combat.stage}단계`;
    this.els.missionTitle.textContent = this.combat.stageTitle.replace(/^\d+단계:\s*/, '');

    if (activeTarget && activeTarget.position) {
      const dist = Math.round(this.aircraft.position.distanceTo(activeTarget.position));
      this.els.missionSub.textContent = `${activeTarget.name} (${dist}m)`;
    } else {
      this.els.missionSub.textContent = this.combat.stageSubtitle;
    }

    this.els.hudScore.textContent = this.combat.score.toLocaleString();
    const hpPct = Math.max(0, Math.round((this.aircraft.hp / this.aircraft.maxHp) * 100));
    this.els.hudHp.textContent = `${hpPct}%`;
    this.els.hudHpBar.style.width = `${hpPct}%`;
    this.els.hudHpBar.style.background =
      hpPct > 55
        ? 'linear-gradient(90deg, #22c55e, #4ade80)'
        : hpPct > 28
          ? 'linear-gradient(90deg, #f59e0b, #fde047)'
          : 'linear-gradient(90deg, #dc2626, #f87171)';

    if (this.combat.combo >= 2) {
      this.els.hudCombo.textContent = `x${this.combat.combo} 콤보!`;
      this.els.hudCombo.classList.remove('hidden');
    } else {
      this.els.hudCombo.classList.add('hidden');
    }

    this.els.throttleVal.textContent = `${Math.round(this.aircraft.throttle * 100)}%`;
    this.els.boostBar.style.width = `${Math.round(this.aircraft.boostEnergy)}%`;
    this.els.missileCount.textContent = `${this.combat.missileAmmo}발`;
    this.els.btnMissile.classList.toggle('locked', this.combat.lockProgress >= 1.0 && this.combat.missileAmmo > 0);

    if (this.autopilotEnabled && autopilotStatus) {
      this.els.autopilotBanner.textContent = `✈ ${autopilotStatus} — 조종간을 움직이면 즉시 수동 전환`;
    }
  }

  _loop(now) {
    requestAnimationFrame(this._loop);
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;
    this.frameCount += 1;

    if (this.phase === 'menu') {
      // 시작 화면 배경에서 전투기가 자동으로 섬 상공을 멋지게 순항!
      this.sound.updateEngine(this.aircraft, this.combat, true, dt);
      const ap = computeAutopilotInput(this.aircraft, null, {
        assistLevel: 'easy',
        patrolIndex: this.patrolIndex
      });
      this.patrolIndex = ap.patrolIndex;
      stepFlightPhysics(this.aircraft, ap, dt, 'easy', true);
      this.sceneManager.updateAndRender(this.aircraft, this.combat, dt);
      this.hudRenderer.ctx.clearRect(0, 0, this.hudRenderer.width, this.hudRenderer.height);
      return;
    }

    if (this.phase === 'paused') {
      this.sound.updateEngine(this.aircraft, this.combat, true, dt);
      this.sceneManager.updateAndRender(this.aircraft, this.combat, 0.0001);
      return;
    }

    if (this.phase === 'gameover') {
      this.sound.updateEngine(this.aircraft, this.combat, true, dt);
      this.sceneManager.updateAndRender(this.aircraft, this.combat, dt);
      return;
    }

    // === PLAYING ===
    const userInput = this.input.sample(dt);
    const activeTarget = getActiveObjectiveTarget(this.combat, this.aircraft.position);

    // 자동비행 중 사용자가 직접 조종간을 크게 움직이면 즉시 수동으로 자연스럽게 전환
    if (this.autopilotEnabled && userInput.hasManualSteering) {
      this.setAutopilot(false);
      this.showBanner('조종간 입력 감지 → 수동 조종 전환', 'success', 1.5);
    }

    let flightInput = userInput;
    let fireInput = { cannon: userInput.cannon, missile: userInput.missile };
    let autopilotStatus = '';

    if (this.autopilotEnabled) {
      const ap = computeAutopilotInput(this.aircraft, activeTarget, {
        assistLevel: this.selectedAssist,
        patrolIndex: this.patrolIndex,
        lockProgress: this.combat.lockProgress
      });
      this.patrolIndex = ap.patrolIndex;
      autopilotStatus = ap.statusText;

      flightInput = {
        pitch: ap.pitch,
        roll: ap.roll,
        yaw: ap.yaw,
        throttle: ap.throttle,
        boost: ap.boost || userInput.boost
      };
      this.input.setThrottle(ap.throttle);

      fireInput = {
        cannon: userInput.cannon || ap.autoFireCannon,
        missile: userInput.missile || ap.autoFireMissile
      };
    }

    stepFlightPhysics(this.aircraft, flightInput, dt, this.selectedAssist, this.autopilotEnabled);
    stepCombat(this.combat, this.aircraft, dt, this.selectedAssist, fireInput);
    this._processEvents();

    // 안전 경보 표시 (GCAS 충돌 방지 / 실속 / 작전 반경 외곽)
    if (this.warningSoundCooldown > 0) this.warningSoundCooldown -= dt;
    if (this.aircraft.warnings.gcasActive) {
      this.showBanner('▲ 고도 주의! 지형 충돌 방지 자동 상승 중', 'warn', 0.4);
      if (this.warningSoundCooldown <= 0) {
        this.sound.playWarning();
        this.warningSoundCooldown = 0.7;
      }
    } else if (this.aircraft.warnings.stall) {
      this.showBanner('⚠ 속도 부족! 엔진 스로틀을 올리세요', 'warn', 0.4);
    } else if (this.aircraft.warnings.outOfBounds) {
      this.showBanner('↩ 작전 공역 외곽 — 기수를 섬 방향으로 돌리세요', 'warn', 0.4);
    }

    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) {
        this.els.alertBanner.classList.add('hidden');
      }
    }

    // 사망/추락 판정
    if (!this.aircraft.alive) {
      const reason =
        this.aircraft.telemetry.agl <= 12
          ? '지면 또는 해수면과 충돌했습니다. (쉬움/보통 모드에서는 충돌 방지가 작동합니다)'
          : '적기의 공격으로 기체가 손상되었습니다.';
      this.triggerGameOver(reason);
      return;
    }

    this.sound.updateEngine(this.aircraft, this.combat, false, dt);
    this.sceneManager.updateAndRender(this.aircraft, this.combat, dt);
    this._syncDomHud(activeTarget, autopilotStatus);
    const headerRect = this.els.hudHeaderStack?.getBoundingClientRect();
    const missionRect = this.els.missionCard?.getBoundingClientRect();
    const actionsRect = this.els.topActions?.getBoundingClientRect();
    const bannersRect = this.els.hudBanners?.getBoundingClientRect();
    const controlsRect = this.els.controlsLayer?.getBoundingClientRect();
    const hasVisibleBanners = Boolean(bannersRect && bannersRect.height > 1);
    this.hudRenderer.render(this.aircraft, this.combat, this.sceneManager, {
      dt,
      activeTarget,
      hudLayout: {
        headerBottom: headerRect ? headerRect.bottom : 120,
        missionRight: missionRect ? missionRect.right : 240,
        topActionsLeft: actionsRect ? actionsRect.left : window.innerWidth - 340,
        topActionsBottom: actionsRect ? actionsRect.bottom : 48,
        bannersTop: hasVisibleBanners ? bannersRect.top : null,
        bottomControlsTop: controlsRect ? controlsRect.top : window.innerHeight - 140
      }
    });
  }
}

new SkyFalconGame();
