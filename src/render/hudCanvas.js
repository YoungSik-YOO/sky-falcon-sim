import { CARRIER_POS } from '../sim/terrain.js';

/**
 * 60fps Canvas 2D 전투기 HUD 렌더러
 * 인공 수평의(Pitch Ladder), 방위 나침반, 목표 잠금 다이아몬드, 화면 외곽 유도 화살표, 미니 레이더, 속도선/G-이펙트를 그린다.
 */
export class HudRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.damageFlash = 0;
    this.sonicFlash = 0;
    this.lastLayout = { compass: null, radar: null, horizon: null };
    this.resize();
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = this.canvas.clientWidth || window.innerWidth;
    this.height = this.canvas.clientHeight || window.innerHeight;
    this.canvas.width = Math.floor(this.width * dpr);
    this.canvas.height = Math.floor(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  triggerDamageFlash() {
    this.damageFlash = 0.85;
  }

  triggerSonicFlash() {
    this.sonicFlash = 1.0;
  }

  render(aircraft, combat, sceneManager, options = {}) {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const isShort = h < 520;
    const isPortrait = w < 540 && h > w;
    const compact = w < 768 || isShort;
    const isCockpit = sceneManager.cameraMode === 'cockpit';
    const dt = options.dt || 0.016;
    const hudLayout = options.hudLayout || {};

    ctx.clearRect(0, 0, w, h);

    if (!aircraft.alive) return;

    const cx = w * 0.5;
    const cy = h * 0.5;
    const hudColor = isCockpit ? 'rgba(56, 255, 168, 0.88)' : 'rgba(110, 231, 255, 0.84)';
    const hudDim = isCockpit ? 'rgba(56, 255, 168, 0.38)' : 'rgba(110, 231, 255, 0.32)';

    // 1. 애프터버너 속도선 & G-Force 비네팅 & 피격 플래시
    if (aircraft.afterburner) {
      this._drawSpeedLines(ctx, w, h, cx, cy);
    }
    if (aircraft.gForce > 4.2) {
      const alpha = Math.min(0.45, (aircraft.gForce - 4.2) * 0.09);
      const grad = ctx.createRadialGradient(cx, cy, Math.min(w, h) * 0.25, cx, cy, Math.max(w, h) * 0.72);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, `rgba(0, 8, 20, ${alpha.toFixed(3)})`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }
    if (this.damageFlash > 0) {
      this.damageFlash = Math.max(0, this.damageFlash - dt * 2.2);
      ctx.fillStyle = `rgba(239, 68, 68, ${(this.damageFlash * 0.34).toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
    }

    // 2. 상단 방위 나침반 테이프 위치 계산 (DOM 헤더·액션 버튼·배너와 절대 겹치지 않도록 배치)
    const tapeW = w <= 340 ? 136 : compact ? 156 : 236;
    const headerBottom = hudLayout.headerBottom || (isPortrait ? 150 : 96);
    const topActionsBottom = hudLayout.topActionsBottom || 44;
    const missionRight = hudLayout.missionRight || 0;
    const topActionsLeft = hudLayout.topActionsLeft ?? w;
    const bannersTop = hudLayout.bannersTop;

    const fitsTopCenterGap =
      !isPortrait &&
      !isShort &&
      cx - tapeW * 0.5 >= missionRight + 12 &&
      cx + tapeW * 0.5 <= topActionsLeft - 12 &&
      (!bannersTop || bannersTop >= 54);

    const fitsShortMidGap =
      isShort &&
      cx - tapeW * 0.5 >= missionRight + 8 &&
      (!bannersTop || bannersTop >= topActionsBottom + 40);

    const compassY = fitsTopCenterGap
      ? 32
      : fitsShortMidGap
        ? topActionsBottom + 19
        : headerBottom + 20;

    // 3. 인공 수평의 & 피치 래더 (나침반 아래 여백에 맞춰 안전 반경 자동 보정)
    const baseLadderRadius = isShort ? 62 : w <= 380 ? 68 : compact ? 76 : 122;
    const maxSafeRadius = Math.max(42, Math.floor(cy - (compassY + 22)));
    const ladderRadius = Math.min(baseLadderRadius, maxSafeRadius);
    this._drawArtificialHorizon(ctx, cx, cy, aircraft, compact, isCockpit, hudColor, hudDim, ladderRadius);

    // 4. 중앙 조준 십자선 (Boresight Reticle)
    this._drawCenterReticle(ctx, cx, cy, hudColor, isCockpit);

    // 5. 상단 방위 나침반 렌더링
    const smoothHeadingDeg =
      Number.isFinite(aircraft.telemetry.headingRad)
        ? ((aircraft.telemetry.headingRad * 180) / Math.PI + 360) % 360
        : aircraft.telemetry.headingDeg;
    this._drawCompassTape(ctx, cx, compassY, smoothHeadingDeg, compact, hudColor, tapeW);

    // 6. 좌/우 속도 & 고도 HUD 수치 브래킷
    this._drawFlightTapes(ctx, w, cx, cy, aircraft, compact, hudColor, hudDim, ladderRadius);

    // 7. 3D 목표 마커, 락온 다이아몬드 & 화면 외곽 유도 화살표
    this._drawTargetMarkers(ctx, w, h, aircraft, combat, sceneManager, options.activeTarget, compact, hudLayout);

    // 8. 미니 레이더 (상단 헤더/액션 바 아래, 하단 무장 버튼 위쪽 빈 공간에 배치)
    this._drawMiniRadar(ctx, w, h, aircraft, combat, compact, isShort, isPortrait, hudColor, hudLayout);

    // 8. 음속 돌파 배너
    if (this.sonicFlash > 0) {
      this.sonicFlash = Math.max(0, this.sonicFlash - dt * 0.65);
      ctx.save();
      ctx.font = `800 ${compact ? 16 : 22}px "Pretendard", "Malgun Gothic", sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillStyle = `rgba(224, 242, 254, ${Math.min(1, this.sonicFlash * 1.4).toFixed(2)})`;
      ctx.shadowColor = '#38bdf8';
      ctx.shadowBlur = 14;
      ctx.fillText('⚡ MACH 1.0 음속 돌파!', cx, cy - (compact ? 74 : 112));
      ctx.restore();
    }
  }

  _drawSpeedLines(ctx, w, h, cx, cy) {
    ctx.save();
    ctx.strokeStyle = 'rgba(186, 230, 253, 0.28)';
    ctx.lineWidth = 1.6;
    const count = 20;
    const t = performance.now() * 0.008;
    const maxR = Math.hypot(cx, cy);
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + Math.sin(t + i) * 0.05;
      const r1 = maxR * (0.58 + ((i * 19 + t * 25) % 25) * 0.01);
      const r2 = maxR * 1.02;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(angle) * r1, cy + Math.sin(angle) * r1);
      ctx.lineTo(cx + Math.cos(angle) * r2, cy + Math.sin(angle) * r2);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawArtificialHorizon(ctx, cx, cy, aircraft, compact, isCockpit, color, dimColor, ladderRadius) {
    const bankRad = Number.isFinite(aircraft.telemetry.bankRad)
      ? aircraft.telemetry.bankRad
      : (aircraft.telemetry.bankDeg * Math.PI) / 180;
    const pitchDeg = Number.isFinite(aircraft.telemetry.pitchRad)
      ? (aircraft.telemetry.pitchRad * 180) / Math.PI
      : aircraft.telemetry.pitchDeg;
    const pxPerDeg = compact ? 3.0 : 4.2;

    this.lastLayout.horizon = {
      x: cx - ladderRadius,
      y: cy - ladderRadius,
      width: ladderRadius * 2,
      height: ladderRadius * 2
    };

    ctx.save();
    // 원형 클리핑 영역 내부에만 수평선 표시 (화면 깔끔함 유지)
    ctx.beginPath();
    ctx.arc(cx, cy, ladderRadius, 0, Math.PI * 2);
    ctx.clip();

    ctx.translate(cx, cy);
    // 기체가 우측으로 기울면(bankRad > 0) 지평선은 반시계(-bankRad)로 회전
    ctx.rotate(-bankRad);

    const halfWidth = compact ? Math.round(ladderRadius * 0.62) : 76;
    const gap = compact ? 16 : 24;

    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.font = `600 ${compact ? 10 : 11}px monospace`;
    ctx.textBaseline = 'middle';

    // -60도 ~ +60도 10도 간격 피치 래더
    for (let deg = -60; deg <= 60; deg += 10) {
      const y = (pitchDeg - deg) * pxPerDeg;
      if (Math.abs(y) > ladderRadius + 12) continue;

      const isHorizon = deg === 0;
      const lineW = isHorizon ? halfWidth * 1.25 : halfWidth * 0.68;

      ctx.lineWidth = isHorizon ? 2 : 1.3;
      ctx.strokeStyle = isHorizon ? color : dimColor;

      if (deg < 0) {
        ctx.setLineDash([5, 4]);
      } else {
        ctx.setLineDash([]);
      }

      ctx.beginPath();
      ctx.moveTo(-lineW, y);
      ctx.lineTo(-gap, y);
      ctx.moveTo(gap, y);
      ctx.lineTo(lineW, y);
      ctx.stroke();

      if (!isHorizon && (isCockpit || deg % 20 === 0)) {
        ctx.setLineDash([]);
        ctx.textAlign = 'right';
        ctx.fillText(`${deg}`, -lineW - 4, y);
        ctx.textAlign = 'left';
        ctx.fillText(`${deg}`, lineW + 4, y);
      }
    }

    ctx.restore();
  }

  _drawCenterReticle(ctx, cx, cy, color, isCockpit) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = isCockpit ? 2 : 1.6;

    // 기체 기수 기준 마크 (- v -)
    ctx.beginPath();
    ctx.moveTo(cx - 18, cy);
    ctx.lineTo(cx - 6, cy);
    ctx.lineTo(cx, cy + 6);
    ctx.lineTo(cx + 6, cy);
    ctx.lineTo(cx + 18, cy);
    ctx.stroke();

    // 중앙 도트
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(cx, cy, 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  _drawCompassTape(ctx, cx, y, headingDeg, compact, color, tapeW = compact ? 156 : 236) {
    const pxPerDeg = tapeW / 90; // 90도 시야 표시

    this.lastLayout.compass = {
      x: cx - tapeW / 2,
      y: y - 16,
      width: tapeW,
      height: 36
    };

    ctx.save();
    ctx.beginPath();
    ctx.rect(cx - tapeW / 2, y - 16, tapeW, 30);
    ctx.clip();

    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1.2;
    ctx.font = `700 ${compact ? 10 : 11}px monospace`;
    ctx.textAlign = 'center';

    const cardinals = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
    const startDeg = Math.floor((headingDeg - 50) / 15) * 15;

    for (let d = startDeg; d <= headingDeg + 50; d += 15) {
      const norm = ((d % 360) + 360) % 360;
      const x = cx + (d - headingDeg) * pxPerDeg;
      ctx.beginPath();
      ctx.moveTo(x, y + 6);
      ctx.lineTo(x, y + 12);
      ctx.stroke();
      const label = cardinals[norm] || `${String(norm).padStart(3, '0')}`;
      ctx.fillText(label, x, y + 1);
    }
    ctx.restore();

    // 중앙 삼각형 지시자 + 디지털 방위 박스
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(cx, y + 12);
    ctx.lineTo(cx - 5, y + 19);
    ctx.lineTo(cx + 5, y + 19);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  _drawFlightTapes(ctx, w, cx, cy, aircraft, compact, color, dimColor, ladderRadius) {
    const boxW = compact ? (w <= 380 ? 58 : 62) : 78;
    const boxH = compact ? 40 : 48;
    const minOffset = ladderRadius + boxW * 0.5 + 8;
    const maxOffset = cx - boxW * 0.5 - 6;
    const offsetX = compact ? Math.min(maxOffset, Math.max(minOffset, Math.min(126, cx - 50))) : 196;

    ctx.save();
    // 좌측 속도 표시
    const lx = cx - offsetX - boxW * 0.5;
    ctx.fillStyle = 'rgba(7, 17, 31, 0.48)';
    ctx.strokeStyle = dimColor;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(lx, cy - boxH * 0.5, boxW, boxH, 8);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = 'rgba(186, 230, 253, 0.78)';
    ctx.font = `600 ${compact ? 9 : 10}px "Pretendard", sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText('속도 km/h', lx + boxW * 0.5, cy - 9);

    ctx.fillStyle = aircraft.afterburner ? '#fde047' : color;
    ctx.font = `800 ${compact ? 14 : 17}px monospace`;
    ctx.fillText(`${aircraft.telemetry.speedKmh}`, lx + boxW * 0.5, cy + 9);

    ctx.fillStyle = aircraft.mach >= 1 ? '#fde047' : 'rgba(224, 242, 254, 0.75)';
    ctx.font = `700 ${compact ? 9 : 10}px monospace`;
    ctx.fillText(`M ${aircraft.mach.toFixed(2)}`, lx + boxW * 0.5, cy + boxH * 0.5 + 13);

    // 우측 고도 표시
    const rx = cx + offsetX - boxW * 0.5;
    ctx.fillStyle = aircraft.warnings.lowAltitude ? 'rgba(127, 29, 29, 0.62)' : 'rgba(7, 17, 31, 0.48)';
    ctx.strokeStyle = aircraft.warnings.lowAltitude ? '#f87171' : dimColor;
    ctx.beginPath();
    ctx.roundRect(rx, cy - boxH * 0.5, boxW, boxH, 8);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = 'rgba(186, 230, 253, 0.78)';
    ctx.font = `600 ${compact ? 9 : 10}px "Pretendard", sans-serif`;
    ctx.fillText('고도 m', rx + boxW * 0.5, cy - 9);

    ctx.fillStyle = aircraft.warnings.lowAltitude ? '#fca5a5' : color;
    ctx.font = `800 ${compact ? 14 : 17}px monospace`;
    ctx.fillText(`${aircraft.telemetry.altitude}`, rx + boxW * 0.5, cy + 9);

    ctx.fillStyle = aircraft.gForce > 5.5 ? '#fb923c' : 'rgba(224, 242, 254, 0.75)';
    ctx.font = `700 ${compact ? 9 : 10}px monospace`;
    ctx.fillText(`${aircraft.gForce.toFixed(1)} G`, rx + boxW * 0.5, cy + boxH * 0.5 + 13);

    ctx.restore();
  }

  _drawTargetMarkers(ctx, w, h, aircraft, combat, sceneManager, activeTarget, compact, hudLayout = {}) {
    // 모든 생존 적기 마커 표시
    for (let i = 0; i < combat.enemies.length; i++) {
      const e = combat.enemies[i];
      if (!e.alive) continue;
      const proj = sceneManager.projectToScreen(e.position);
      if (!proj.inFront) continue;
      if (proj.x < -30 || proj.x > w + 30 || proj.y < -30 || proj.y > h + 30) continue;

      const dist = Math.round(aircraft.position.distanceTo(e.position));
      const isLockTarget = combat.lockTargetId === e.id;
      const locked = isLockTarget && combat.lockProgress >= 1.0;

      ctx.save();
      const boxS = e.kind === 'flagship' ? 28 : 18;
      ctx.strokeStyle = locked ? '#ef4444' : isLockTarget ? '#facc15' : '#fb7185';
      ctx.lineWidth = locked ? 2.4 : 1.6;

      // 타겟 사각 브래킷
      ctx.strokeRect(proj.x - boxS, proj.y - boxS, boxS * 2, boxS * 2);

      // 미사일 잠금 진행 회전 링
      if (isLockTarget) {
        const radius = boxS + 26 * (1 - combat.lockProgress) + 5;
        ctx.beginPath();
        ctx.arc(proj.x, proj.y, radius, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * combat.lockProgress);
        ctx.strokeStyle = locked ? '#ef4444' : '#facc15';
        ctx.lineWidth = 2.6;
        ctx.stroke();

        ctx.fillStyle = locked ? '#fecaca' : '#fef08a';
        ctx.font = `800 ${compact ? 10 : 12}px "Pretendard", sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText(locked ? 'LOCK ON! 미사일 발사!' : '조준 잠금 중...', proj.x, proj.y - boxS - 10);
      }

      // 거리 및 체력 바
      ctx.fillStyle = '#fff';
      ctx.font = `700 ${compact ? 10 : 11}px monospace`;
      ctx.textAlign = 'center';
      ctx.fillText(`${dist}m`, proj.x, proj.y + boxS + 14);

      if (e.hp < e.maxHp || e.kind === 'flagship') {
        const barW = boxS * 2;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.75)';
        ctx.fillRect(proj.x - boxS, proj.y + boxS + 20, barW, 4);
        ctx.fillStyle = '#ef4444';
        ctx.fillRect(proj.x - boxS, proj.y + boxS + 20, barW * (e.hp / e.maxHp), 4);
      }

      ctx.restore();
    }

    // 최우선 목표(링 또는 적기) 화면 내부 다이아몬드 / 화면 외곽 유도 화살표
    if (!activeTarget || !activeTarget.position) return;

    const proj = sceneManager.projectToScreen(activeTarget.position);
    const dist = Math.round(aircraft.position.distanceTo(activeTarget.position));
    const margin = compact ? 42 : 58;
    const onScreen =
      proj.inFront &&
      proj.x >= margin &&
      proj.x <= w - margin &&
      proj.y >= margin + 34 &&
      proj.y <= h - margin - 40;

    if (onScreen && activeTarget.type === 'ring') {
      ctx.save();
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(proj.x, proj.y - 20);
      ctx.lineTo(proj.x + 20, proj.y);
      ctx.lineTo(proj.x, proj.y + 20);
      ctx.lineTo(proj.x - 20, proj.y);
      ctx.closePath();
      ctx.stroke();

      ctx.fillStyle = '#fef08a';
      ctx.font = `800 ${compact ? 11 : 12}px "Pretendard", sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(`링 통과 ${dist}m`, proj.x, proj.y - 26);
      ctx.restore();
    } else if (!onScreen) {
      // 화면 밖에 있을 때 가장자리 유도 화살표 (초등학생도 길 잃지 않도록!)
      let dx = proj.x - w * 0.5;
      let dy = proj.y - h * 0.5;
      if (!proj.inFront) {
        dx = -dx;
        dy = -dy;
      }
      const angle = Math.atan2(dy, dx);
      const rx = w * 0.5 - margin;
      const ry = h * 0.5 - (compact ? 95 : 88);
      const ax = w * 0.5 + Math.cos(angle) * Math.min(rx, Math.abs(rx / (Math.cos(angle) || 0.001)));
      const ay = h * 0.5 + Math.sin(angle) * Math.min(ry, Math.abs(ry / (Math.sin(angle) || 0.001)));

      const clampedX = Math.max(margin, Math.min(w - margin, ax));
      const minY = Math.max(88, (hudLayout.headerBottom || 88) + 18);
      const maxY = Math.min(h - (compact ? 140 : 96), (hudLayout.bottomControlsTop || h - 120) - 24);
      const clampedY = Math.max(minY, Math.min(Math.max(minY, maxY), ay));

      ctx.save();
      ctx.translate(clampedX, clampedY);
      ctx.rotate(angle);
      ctx.fillStyle = activeTarget.type === 'ring' ? '#facc15' : '#fb7185';
      ctx.beginPath();
      ctx.moveTo(14, 0);
      ctx.lineTo(-9, -9);
      ctx.lineTo(-5, 0);
      ctx.lineTo(-9, 9);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.fillStyle = activeTarget.type === 'ring' ? '#fef08a' : '#fecdd3';
      ctx.font = `700 ${compact ? 10 : 11}px "Pretendard", sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(`${activeTarget.type === 'ring' ? '목표 링' : '적기'} ${dist}m`, clampedX, clampedY + 20);
      ctx.restore();
    }
  }

  _drawMiniRadar(ctx, w, h, aircraft, combat, compact, isShort, isPortrait, color, hudLayout = {}) {
    const r = isShort ? 30 : w <= 340 ? 29 : compact ? 33 : 48;
    const cx = w - r - (compact ? 10 : 18);
    const topAnchor =
      isPortrait || (!isShort && w < 820)
        ? Math.max(hudLayout.headerBottom || 156, 110)
        : Math.max(hudLayout.topActionsBottom || 46, 44);
    const rawCy = topAnchor + r + (isShort ? 8 : 12);
    const bottomLimit = (hudLayout.bottomControlsTop || h - 140) - r - 8;
    const cy = Math.min(rawCy, Math.max(topAnchor + r + 4, bottomLimit));
    const radarRange = 2200;
    const headingRad = Number.isFinite(aircraft.telemetry.headingRad)
      ? aircraft.telemetry.headingRad
      : (aircraft.telemetry.headingDeg * Math.PI) / 180;

    this.lastLayout.radar = {
      x: cx - r,
      y: cy - r,
      width: r * 2,
      height: r * 2
    };

    ctx.save();
    // 레이더 원판 배경
    ctx.fillStyle = 'rgba(6, 18, 32, 0.65)';
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // 동심원 & 십자선
    ctx.strokeStyle = 'rgba(110, 231, 255, 0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.5, 0, Math.PI * 2);
    ctx.moveTo(cx - r, cy);
    ctx.lineTo(cx + r, cy);
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx, cy + r);
    ctx.stroke();

    // 기체 방위 기준으로 월드 상대좌표를 회전시켜 위쪽이 항상 기수 정면이 되도록 표시
    const plotPoint = (wx, wz, fill, size, isSquare = false) => {
      const dx = wx - aircraft.position.x;
      const dz = wz - aircraft.position.z;
      const cos = Math.cos(headingRad);
      const sin = Math.sin(headingRad);
      // headingRad = 0(-Z)일 때: rx = dx, ry = dz (앞쪽이 -y 위쪽)
      const localRight = dx * cos + dz * sin;
      const localForward = dx * sin - dz * cos;

      let px = (localRight / radarRange) * (r - 5);
      let py = -(localForward / radarRange) * (r - 5);
      const d = Math.hypot(px, py);
      if (d > r - 5) {
        px = (px / d) * (r - 5);
        py = (py / d) * (r - 5);
      }

      ctx.fillStyle = fill;
      if (isSquare) {
        ctx.fillRect(cx + px - size, cy + py - size, size * 2, size * 2);
      } else {
        ctx.beginPath();
        ctx.arc(cx + px, cy + py, size, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    // 항공모함 표시 (청록 사각형)
    plotPoint(CARRIER_POS.x, CARRIER_POS.z, '#38bdf8', 3, true);

    // 링 표시 (황금 점)
    for (let i = 0; i < combat.rings.length; i++) {
      const ring = combat.rings[i];
      if (!ring.passed) {
        plotPoint(ring.position.x, ring.position.z, '#facc15', 3.2);
      }
    }

    // 적기 표시 (빨간 점)
    for (let i = 0; i < combat.enemies.length; i++) {
      const e = combat.enemies[i];
      if (e.alive) {
        plotPoint(e.position.x, e.position.z, e.kind === 'flagship' ? '#f43f5e' : '#ef4444', e.kind === 'flagship' ? 4.5 : 3.2);
      }
    }

    // 내 전투기 중앙 삼각형
    ctx.fillStyle = '#4ade80';
    ctx.beginPath();
    ctx.moveTo(cx, cy - 5);
    ctx.lineTo(cx - 4, cy + 4);
    ctx.lineTo(cx + 4, cy + 4);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }
}
