import * as THREE from 'three';
import { CARRIER_POS, getTerrainHeight } from '../sim/terrain.js';
import { getAircraftBasis } from '../sim/flightPhysics.js';

const SUN_DIR = new THREE.Vector3(0.55, 0.48, -0.68).normalize();

/**
 * Three.js 기반 사실적 3D 전투기 월드 렌더러
 */
export class SceneManager {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance'
    });
    this.viewportWidth = canvas.clientWidth || window.innerWidth;
    this.viewportHeight = canvas.clientHeight || window.innerHeight;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(this.viewportWidth, this.viewportHeight, false);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x8ec3e8, 0.00022);

    this.camera = new THREE.PerspectiveCamera(64, this.viewportWidth / this.viewportHeight, 0.5, 16000);
    this.cameraMode = 'chase'; // 'chase' | 'cockpit' | 'orbit'
    this.cameraShake = 0;

    // 카메라 보간용 상태
    this._camPos = new THREE.Vector3(0, 155, 320);
    this._camLook = new THREE.Vector3(0, 145, 220);
    this._tmpLookTarget = new THREE.Vector3();
    this._tmpBasis = {
      forward: new THREE.Vector3(),
      right: new THREE.Vector3(),
      up: new THREE.Vector3()
    };

    // 동적 엔티티 맵
    this.ringMeshes = new Map();
    this.enemyMeshes = new Map();
    this.projectileMeshes = new Map();
    this.enemyProjectileMeshes = new Map();
    this.missileMeshes = new Map();
    this.explosions = [];
    this.smokeParticles = [];
    this.clouds = [];

    // 윙팁 궤적(Contrail) 버퍼
    this.trailLength = 34;
    this.leftTrailPts = [];
    this.rightTrailPts = [];
    this.sonicBoomMesh = null;
    this.sonicBoomTimer = 0;

    this._elapsed = 0;

    this._setupLighting();
    this._setupSkyDome();
    this._setupOcean();
    this._setupTerrain();
    this._setupCarrier();
    this._setupClouds();
    this._setupPlayerJet();
    this._setupContrails();
    this._setupCockpitRig();
    this._setupSharedCombatGeometries();
  }

  _setupLighting() {
    const hemi = new THREE.HemisphereLight(0xbde2ff, 0x2b4b6f, 0.95);
    this.scene.add(hemi);

    const sunLight = new THREE.DirectionalLight(0xfff4de, 2.2);
    sunLight.position.copy(SUN_DIR).multiplyScalar(3000);
    this.scene.add(sunLight);

    const rimLight = new THREE.DirectionalLight(0x7cc4ff, 0.55);
    rimLight.position.set(-1200, 600, 1400);
    this.scene.add(rimLight);
  }

  _setupSkyDome() {
    const skyGeo = new THREE.SphereGeometry(12000, 32, 20);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uSunDir: { value: SUN_DIR.clone() }
      },
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uSunDir;
        varying vec3 vWorldDir;
        void main() {
          vec3 dir = normalize(vWorldDir);
          float h = clamp(dir.y, 0.0, 1.0);
          vec3 horizonColor = vec3(0.76, 0.89, 0.98);
          vec3 midSkyColor  = vec3(0.24, 0.56, 0.90);
          vec3 zenithColor  = vec3(0.05, 0.19, 0.47);
          vec3 col = mix(horizonColor, midSkyColor, pow(h, 0.42));
          col = mix(col, zenithColor, pow(h, 1.15));

          // 태양 광채 및 디스크
          float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
          col += vec3(1.0, 0.92, 0.75) * pow(sunDot, 16.0) * 0.32;
          col += vec3(1.0, 0.98, 0.90) * smoothstep(0.9985, 0.9996, sunDot) * 1.4;

          // 지평선 아래는 깊은 바다색으로 자연스럽게 블렌딩
          if (dir.y < 0.0) {
            col = mix(horizonColor, vec3(0.07, 0.24, 0.42), clamp(-dir.y * 5.0, 0.0, 1.0));
          }
          gl_FragColor = vec4(col, 1.0);
        }
      `
    });
    this.skyDome = new THREE.Mesh(skyGeo, skyMat);
    this.scene.add(this.skyDome);
  }

  _setupOcean() {
    const oceanGeo = new THREE.PlaneGeometry(18000, 18000, 1, 1);
    oceanGeo.rotateX(-Math.PI / 2);

    this.oceanMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uSunDir: { value: SUN_DIR.clone() },
        uFogColor: { value: new THREE.Color(0x8ec3e8) },
        uFogDensity: { value: 0.00022 }
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        varying vec3 vWorldPos;

        void main() {
          vec2 p = vWorldPos.xz;
          // 다중 방향 해수면 파도 패턴 (고속 저공 비행 시 속도감 극대화)
          float w1 = sin(p.x * 0.045 + uTime * 1.6) * cos(p.y * 0.038 - uTime * 1.2);
          float w2 = sin((p.x + p.y) * 0.11 - uTime * 2.4) * 0.5;
          float w3 = cos((p.x * 0.23 - p.y * 0.19) + uTime * 3.1) * 0.25;
          float wave = (w1 + w2 + w3) * 0.35;

          vec3 normal = normalize(vec3(
            cos(p.x * 0.045 + uTime * 1.6) * 0.12 + cos((p.x + p.y) * 0.11 - uTime * 2.4) * 0.08,
            1.0,
            sin(p.y * 0.038 - uTime * 1.2) * 0.12 - sin((p.x - p.y) * 0.14 + uTime * 2.1) * 0.08
          ));

          vec3 viewDir = normalize(cameraPosition - vWorldPos);
          float fresnel = pow(1.0 - max(dot(viewDir, normal), 0.0), 3.2);

          vec3 deepWater = vec3(0.02, 0.16, 0.34);
          vec3 shallowGlow = vec3(0.05, 0.34, 0.54);
          vec3 skyReflect = vec3(0.55, 0.78, 0.95);

          vec3 col = mix(deepWater, shallowGlow, clamp(wave * 0.5 + 0.5, 0.0, 1.0));
          col = mix(col, skyReflect, fresnel * 0.58);

          // 태양 반사광(Specular Glint)
          vec3 halfVec = normalize(normalize(uSunDir) + viewDir);
          float spec = pow(max(dot(normal, halfVec), 0.0), 96.0);
          col += vec3(1.0, 0.95, 0.82) * spec * 1.15;

          // 거리 기반 지수 안개
          float dist = length(cameraPosition - vWorldPos);
          float fogFactor = 1.0 - exp(-pow(dist * uFogDensity, 2.0));
          col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

          gl_FragColor = vec4(col, 1.0);
        }
      `
    });

    const ocean = new THREE.Mesh(oceanGeo, this.oceanMat);
    ocean.position.y = 0;
    this.scene.add(ocean);
  }

  _setupTerrain() {
    // getTerrainHeight(x, z)와 1:1 일치하는 열도 지형 메쉬 생성 (모바일 GPU 최적화 세그먼트)
    const size = 6800;
    const segments = 112;
    const geo = new THREE.PlaneGeometry(size, size, segments, segments);
    geo.rotateX(-Math.PI / 2);

    const posAttr = geo.attributes.position;
    const colors = new Float32Array(posAttr.count * 3);
    const cSand = new THREE.Color(0xd8c395);
    const cGrass = new THREE.Color(0x3a6f3f);
    const cForest = new THREE.Color(0x285235);
    const cRock = new THREE.Color(0x5d5b59);
    const cSnow = new THREE.Color(0xedf4fa);
    const tmpCol = new THREE.Color();

    for (let i = 0; i < posAttr.count; i++) {
      const x = posAttr.getX(i);
      const z = posAttr.getZ(i);
      const h = getTerrainHeight(x, z);

      // 바다 아래로 살짝 내려 Z-fighting 방지
      posAttr.setY(i, h > 0.2 ? h : -8);

      if (h < 12) {
        tmpCol.copy(cSand);
      } else if (h < 90) {
        tmpCol.copy(cSand).lerp(cGrass, (h - 12) / 78);
      } else if (h < 195) {
        tmpCol.copy(cGrass).lerp(cForest, (h - 90) / 105);
      } else if (h < 285) {
        tmpCol.copy(cForest).lerp(cRock, (h - 195) / 90);
      } else {
        tmpCol.copy(cRock).lerp(cSnow, Math.min(1, (h - 285) / 85));
      }

      colors[i * 3] = tmpCol.r;
      colors[i * 3 + 1] = tmpCol.g;
      colors[i * 3 + 2] = tmpCol.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const terrainMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.04,
      flatShading: true
    });

    const terrainMesh = new THREE.Mesh(geo, terrainMat);
    this.scene.add(terrainMesh);
  }

  _setupCarrier() {
    const carrier = new THREE.Group();
    carrier.position.set(CARRIER_POS.x, 0, CARRIER_POS.z);

    const hullMat = new THREE.MeshStandardMaterial({ color: 0x4b5563, roughness: 0.72, metalness: 0.35 });
    const deckMat = new THREE.MeshStandardMaterial({ color: 0x2a313a, roughness: 0.85, metalness: 0.15 });
    const stripeMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
    const whiteMat = new THREE.MeshBasicMaterial({ color: 0xf1f5f9 });

    // 선체
    const hull = new THREE.Mesh(new THREE.BoxGeometry(40, 13, 210), hullMat);
    hull.position.y = 6;
    carrier.add(hull);

    // 비행 갑판
    const deck = new THREE.Mesh(new THREE.BoxGeometry(52, 2.2, 232), deckMat);
    deck.position.y = CARRIER_POS.deckHeight - 1.1;
    carrier.add(deck);

    // 활주로 중앙선 & 착함 표시
    for (let z = -95; z <= 95; z += 18) {
      const dash = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 9), whiteMat);
      dash.rotation.x = -Math.PI / 2;
      dash.position.set(-3, CARRIER_POS.deckHeight + 0.12, z);
      carrier.add(dash);
    }

    const edgeL = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 224), stripeMat);
    edgeL.rotation.x = -Math.PI / 2;
    edgeL.position.set(-24, CARRIER_POS.deckHeight + 0.12, 0);
    carrier.add(edgeL);

    const edgeR = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 224), stripeMat);
    edgeR.rotation.x = -Math.PI / 2;
    edgeR.position.set(24, CARRIER_POS.deckHeight + 0.12, 0);
    carrier.add(edgeR);

    // 우현 함교(Island Superstructure)
    const island = new THREE.Mesh(new THREE.BoxGeometry(10, 22, 34), hullMat);
    island.position.set(20, CARRIER_POS.deckHeight + 11, 14);
    carrier.add(island);

    const bridgeGlass = new THREE.Mesh(
      new THREE.BoxGeometry(10.5, 4, 14),
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.2, metalness: 0.8 })
    );
    bridgeGlass.position.set(20, CARRIER_POS.deckHeight + 17, 6);
    carrier.add(bridgeGlass);

    // 회전 레이더 마스트
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 1.3, 14, 8), hullMat);
    mast.position.set(20, CARRIER_POS.deckHeight + 28, 16);
    carrier.add(mast);

    this.carrierRadar = new THREE.Mesh(new THREE.BoxGeometry(9, 1.8, 1.2), whiteMat);
    this.carrierRadar.position.set(20, CARRIER_POS.deckHeight + 35, 16);
    carrier.add(this.carrierRadar);

    // 유도등
    const beaconRed = new THREE.Mesh(new THREE.SphereGeometry(1.2, 8, 8), new THREE.MeshBasicMaterial({ color: 0xef4444 }));
    beaconRed.position.set(20, CARRIER_POS.deckHeight + 38, 16);
    carrier.add(beaconRed);

    this.scene.add(carrier);
  }

  _setupClouds() {
    const cloudMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 1.0,
      metalness: 0.0,
      transparent: true,
      opacity: 0.84
    });
    const puffGeo = new THREE.IcosahedronGeometry(1, 1);

    // 결정론적 시드 구름 배치 + InstancedMesh 단일 드로우콜 최적화 (모바일 60fps 확보)
    let seed = 42;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    const puffSpecs = [];
    for (let i = 0; i < 64; i++) {
      const angle = rand() * Math.PI * 2;
      const dist = 350 + rand() * 3800;
      const cx = Math.cos(angle) * dist;
      const cz = Math.sin(angle) * dist - 400;
      const cy = 310 + rand() * 520;
      const driftSpeed = 4 + rand() * 8;

      const puffCount = 3 + Math.floor(rand() * 3);
      for (let p = 0; p < puffCount; p++) {
        puffSpecs.push({
          x: cx + (rand() - 0.5) * 95,
          y: cy + (rand() - 0.5) * 18,
          z: cz + (rand() - 0.5) * 70,
          sx: 35 + rand() * 55,
          sy: 16 + rand() * 24,
          sz: 32 + rand() * 50,
          driftSpeed
        });
      }
    }

    this.cloudMesh = new THREE.InstancedMesh(puffGeo, cloudMat, puffSpecs.length);
    this.cloudMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this._cloudDummy = new THREE.Object3D();
    this.clouds = puffSpecs;

    for (let i = 0; i < puffSpecs.length; i++) {
      const c = puffSpecs[i];
      this._cloudDummy.position.set(c.x, c.y, c.z);
      this._cloudDummy.scale.set(c.sx, c.sy, c.sz);
      this._cloudDummy.updateMatrix();
      this.cloudMesh.setMatrixAt(i, this._cloudDummy.matrix);
    }
    this.cloudMesh.instanceMatrix.needsUpdate = true;
    this.scene.add(this.cloudMesh);
  }

  _setupPlayerJet() {
    this.jetGroup = new THREE.Group();

    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0x6b7785,
      roughness: 0.36,
      metalness: 0.62
    });
    const darkMat = new THREE.MeshStandardMaterial({
      color: 0x2c3440,
      roughness: 0.5,
      metalness: 0.55
    });
    const accentMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0284c7,
      emissiveIntensity: 0.45,
      roughness: 0.3,
      metalness: 0.5
    });
    const canopyMat = new THREE.MeshPhysicalMaterial({
      color: 0x8be9fd,
      roughness: 0.08,
      metalness: 0.25,
      transmission: 0.45,
      transparent: true,
      opacity: 0.82
    });

    // 1. 주 동체 (Fuselage)
    const fuselage = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.15, 11.2), bodyMat);
    fuselage.position.set(0, 0, 0.2);
    this.jetGroup.add(fuselage);

    // 2. 레이돔 기수 콘 (Nose Cone - -Z 방향이 정면)
    const nose = new THREE.Mesh(new THREE.ConeGeometry(1.18, 4.8, 6), darkMat);
    nose.rotation.x = -Math.PI / 2;
    nose.scale.set(1.0, 1.0, 0.58);
    nose.position.set(0, -0.05, -7.6);
    this.jetGroup.add(nose);

    // 3. 측면 공기 흡입구 (Air Intakes)
    [-1.45, 1.45].forEach((side) => {
      const intake = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.85, 5.4), darkMat);
      intake.position.set(side, -0.15, -0.2);
      this.jetGroup.add(intake);
    });

    // 4. 유리 캐노피 & 조종석 내부
    const canopy = new THREE.Mesh(new THREE.CapsuleGeometry(0.68, 2.3, 6, 12), canopyMat);
    canopy.rotation.x = Math.PI / 2;
    canopy.scale.set(1.0, 1.0, 0.78);
    canopy.position.set(0, 0.65, -3.1);
    this.jetGroup.add(canopy);

    const pilotHelmet = new THREE.Mesh(
      new THREE.SphereGeometry(0.32, 10, 10),
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.3, metalness: 0.2 })
    );
    pilotHelmet.position.set(0, 0.58, -3.0);
    this.jetGroup.add(pilotHelmet);

    // 5. 스텔스 델타 주익 (Main Swept Wings)
    const wingShape = new THREE.Shape();
    wingShape.moveTo(0, -2.5);
    wingShape.lineTo(6.6, 2.2);
    wingShape.lineTo(6.6, 3.6);
    wingShape.lineTo(0, 3.3);
    wingShape.closePath();

    const wingExtrude = new THREE.ExtrudeGeometry(wingShape, {
      depth: 0.18,
      bevelEnabled: true,
      bevelThickness: 0.04,
      bevelSize: 0.04,
      bevelSegments: 1
    });
    wingExtrude.rotateX(Math.PI / 2);

    const rightWing = new THREE.Mesh(wingExtrude, bodyMat);
    rightWing.position.set(0.8, 0.05, 0.2);
    this.jetGroup.add(rightWing);

    const leftWing = rightWing.clone();
    leftWing.scale.x = -1;
    leftWing.position.set(-0.8, 0.05, 0.2);
    this.jetGroup.add(leftWing);

    // 날개 포인트 데칼 스트라이프
    [-3.4, 3.4].forEach((sx) => {
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.22, 0.4), accentMat);
      stripe.position.set(sx, 0.02, 1.4);
      this.jetGroup.add(stripe);
    });

    // 6. 움직이는 보조익(Ailerons)
    const aileronGeo = new THREE.BoxGeometry(2.3, 0.14, 0.72);
    this.leftAileron = new THREE.Mesh(aileronGeo, darkMat);
    this.leftAileron.position.set(-4.9, -0.02, 3.7);
    this.jetGroup.add(this.leftAileron);

    this.rightAileron = new THREE.Mesh(aileronGeo, darkMat);
    this.rightAileron.position.set(4.9, -0.02, 3.7);
    this.jetGroup.add(this.rightAileron);

    // 7. 움직이는 수평 꼬리날개(Elevators)
    const elevGeo = new THREE.BoxGeometry(2.5, 0.14, 1.45);
    this.leftElevator = new THREE.Mesh(elevGeo, bodyMat);
    this.leftElevator.position.set(-2.4, 0.0, 5.4);
    this.jetGroup.add(this.leftElevator);

    this.rightElevator = new THREE.Mesh(elevGeo, bodyMat);
    this.rightElevator.position.set(2.4, 0.0, 5.4);
    this.jetGroup.add(this.rightElevator);

    // 8. 경사진 쌍수직 꼬리날개 (Canted Twin Vertical Stabilizers - F-22/KF-21 특징)
    const tailShape = new THREE.Shape();
    tailShape.moveTo(0, 0);
    tailShape.lineTo(1.8, 2.35);
    tailShape.lineTo(3.1, 2.35);
    tailShape.lineTo(2.4, 0);
    tailShape.closePath();

    const tailGeo = new THREE.ExtrudeGeometry(tailShape, { depth: 0.12, bevelEnabled: false });
    tailGeo.rotateY(-Math.PI / 2);

    const leftTail = new THREE.Mesh(tailGeo, bodyMat);
    leftTail.position.set(-1.35, 0.45, 3.2);
    leftTail.rotation.z = 0.34;
    this.jetGroup.add(leftTail);

    const rightTail = new THREE.Mesh(tailGeo, bodyMat);
    rightTail.position.set(1.35, 0.45, 3.2);
    rightTail.rotation.z = -0.34;
    this.jetGroup.add(rightTail);

    // 9. 쌍발 제트 노즐 & 애프터버너 플라즈마 불꽃
    this.afterburners = [];
    [-0.78, 0.78].forEach((nx) => {
      const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.56, 1.3, 12), darkMat);
      nozzle.rotation.x = Math.PI / 2;
      nozzle.position.set(nx, -0.04, 6.0);
      this.jetGroup.add(nozzle);

      const outerFlame = new THREE.Mesh(
        new THREE.ConeGeometry(0.44, 3.6, 10),
        new THREE.MeshBasicMaterial({
          color: 0xff7b24,
          transparent: true,
          opacity: 0.85,
          blending: THREE.AdditiveBlending,
          depthWrite: false
        })
      );
      outerFlame.rotation.x = Math.PI / 2;
      outerFlame.position.set(nx, -0.04, 8.2);
      this.jetGroup.add(outerFlame);

      const innerCore = new THREE.Mesh(
        new THREE.ConeGeometry(0.24, 2.4, 10),
        new THREE.MeshBasicMaterial({
          color: 0x7dd3fc,
          transparent: true,
          opacity: 0.95,
          blending: THREE.AdditiveBlending,
          depthWrite: false
        })
      );
      innerCore.rotation.x = Math.PI / 2;
      innerCore.position.set(nx, -0.04, 7.6);
      this.jetGroup.add(innerCore);

      this.afterburners.push({ outerFlame, innerCore, baseZ: 6.6 });
    });

    // 10. 날개 끝 항법등 (좌: 빨강, 우: 초록)
    const navLeft = new THREE.Mesh(new THREE.SphereGeometry(0.18, 6, 6), new THREE.MeshBasicMaterial({ color: 0xff2d2d }));
    navLeft.position.set(-7.3, 0.05, 3.1);
    this.jetGroup.add(navLeft);

    const navRight = new THREE.Mesh(new THREE.SphereGeometry(0.18, 6, 6), new THREE.MeshBasicMaterial({ color: 0x22ff66 }));
    navRight.position.set(7.3, 0.05, 3.1);
    this.jetGroup.add(navRight);

    // 11. 음속 돌파(Mach 1.0) 베이퍼 콘
    const boomGeo = new THREE.ConeGeometry(5.5, 4.5, 24, 1, true);
    boomGeo.rotateX(-Math.PI / 2);
    this.sonicBoomMesh = new THREE.Mesh(
      boomGeo,
      new THREE.MeshBasicMaterial({
        color: 0xe0f2fe,
        transparent: true,
        opacity: 0.0,
        side: THREE.DoubleSide,
        depthWrite: false
      })
    );
    this.sonicBoomMesh.position.set(0, 0, 1.5);
    this.jetGroup.add(this.sonicBoomMesh);

    this.scene.add(this.jetGroup);
  }

  _setupContrails() {
    const makeTrail = () => {
      const positions = new Float32Array(this.trailLength * 3);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      const mat = new THREE.LineBasicMaterial({
        color: 0xf0f9ff,
        transparent: true,
        opacity: 0.45
      });
      const line = new THREE.Line(geo, mat);
      line.frustumCulled = false;
      this.scene.add(line);
      return line;
    };
    this.leftTrailLine = makeTrail();
    this.rightTrailLine = makeTrail();
  }

  _setupCockpitRig() {
    // 조종석 1인칭 시점 전용 캐노피 프레임 & HUD 유리 결합기
    this.cockpitGroup = new THREE.Group();
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.7, metalness: 0.4 });
    const glassMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.09,
      side: THREE.DoubleSide,
      depthWrite: false
    });

    // 좌우 캐노피 아치 스트럿
    const strutL = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.4, 0.1), frameMat);
    strutL.position.set(-1.15, 0.12, -1.65);
    strutL.rotation.z = -0.32;
    this.cockpitGroup.add(strutL);

    const strutR = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.4, 0.1), frameMat);
    strutR.position.set(1.15, 0.12, -1.65);
    strutR.rotation.z = 0.32;
    this.cockpitGroup.add(strutR);

    // 대시보드 상단 글레어실드
    const dash = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.55, 0.9), frameMat);
    dash.position.set(0, -0.78, -1.55);
    this.cockpitGroup.add(dash);

    // 홀로그램 HUD 결합 유리
    const hudGlass = new THREE.Mesh(new THREE.PlaneGeometry(0.82, 0.58), glassMat);
    hudGlass.position.set(0, -0.18, -1.45);
    hudGlass.rotation.x = -0.22;
    this.cockpitGroup.add(hudGlass);

    this.cockpitGroup.visible = false;
    this.camera.add(this.cockpitGroup);
    this.scene.add(this.camera);
  }

  _setupSharedCombatGeometries() {
    this.ringGeo = new THREE.TorusGeometry(42, 2.6, 10, 36);
    this.boltGeo = new THREE.BoxGeometry(0.65, 0.65, 11);
    this.boltMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
    this.enemyBoltGeo = new THREE.SphereGeometry(2.1, 8, 8);
    this.enemyBoltMat = new THREE.MeshBasicMaterial({ color: 0xff3b30 });
    this.missileBodyGeo = new THREE.CylinderGeometry(0.32, 0.32, 4.6, 8);
    this.missileBodyGeo.rotateX(Math.PI / 2);
    this.missileBodyMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.4, metalness: 0.5 });
    this.missileFlameGeo = new THREE.ConeGeometry(0.55, 2.4, 8);
    this.missileFlameGeo.rotateX(Math.PI / 2);
    this.missileFlameMat = new THREE.MeshBasicMaterial({ color: 0xff9500 });
    this.smokeGeo = new THREE.DodecahedronGeometry(1.3, 0);

    // 적기 공용 지오메트리/머티리얼 캐시 (스테이지 전환·재출격 시 GPU 메모리 누수 완전 방지)
    this.enemyAssets = {
      droneCoreGeo: new THREE.OctahedronGeometry(7.5, 0),
      droneCoreMat: new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.35, metalness: 0.7 }),
      droneRingGeo: new THREE.TorusGeometry(11.5, 1.3, 8, 20),
      droneRingMat: new THREE.MeshBasicMaterial({ color: 0xf97316 }),
      droneEyeGeo: new THREE.SphereGeometry(3.2, 8, 8),
      droneEyeMat: new THREE.MeshBasicMaterial({ color: 0xff2d55 }),

      flagshipHullMat: new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.45, metalness: 0.75 }),
      flagshipGlowMat: new THREE.MeshBasicMaterial({ color: 0xff2d55 }),
      flagshipHullGeo: new THREE.BoxGeometry(28, 12, 68),
      flagshipWingGeo: new THREE.BoxGeometry(82, 4.2, 24),
      flagshipBridgeGeo: new THREE.BoxGeometry(14, 9, 20),
      flagshipCoreGeo: new THREE.CylinderGeometry(3.2, 3.2, 6, 10),

      fighterBodyMat: new THREE.MeshStandardMaterial({ color: 0x1f2937, roughness: 0.4, metalness: 0.65 }),
      fighterRedMat: new THREE.MeshBasicMaterial({ color: 0xef4444 }),
      fighterThrusterMat: new THREE.MeshBasicMaterial({ color: 0xff8c00 }),
      fighterBodyGeo: new THREE.ConeGeometry(2.6, 16, 6),
      fighterWingGeo: new THREE.BoxGeometry(15.5, 0.5, 4.6),
      fighterTailGeo: new THREE.BoxGeometry(5.5, 3.5, 0.6),
      fighterThrusterGeo: new THREE.SphereGeometry(1.6, 8, 8)
    };
  }

  _createEnemyMesh(enemy) {
    const group = new THREE.Group();
    const a = this.enemyAssets;

    if (enemy.kind === 'drone') {
      const core = new THREE.Mesh(a.droneCoreGeo, a.droneCoreMat);
      group.add(core);

      const ring = new THREE.Mesh(a.droneRingGeo, a.droneRingMat);
      ring.rotation.x = Math.PI / 2;
      group.add(ring);

      const eye = new THREE.Mesh(a.droneEyeGeo, a.droneEyeMat);
      eye.position.set(0, 0, -6.5);
      group.add(eye);
    } else if (enemy.kind === 'flagship') {
      // 대형 공중 지휘함 보스 (기수 = -Z, 추진기 = +Z)
      const mainHull = new THREE.Mesh(a.flagshipHullGeo, a.flagshipHullMat);
      group.add(mainHull);

      const wing = new THREE.Mesh(a.flagshipWingGeo, a.flagshipHullMat);
      wing.position.set(0, 0, 4);
      group.add(wing);

      const bridge = new THREE.Mesh(a.flagshipBridgeGeo, a.flagshipHullMat);
      bridge.position.set(0, 10, -8);
      group.add(bridge);

      [-30, -14, 14, 30].forEach((x) => {
        const core = new THREE.Mesh(a.flagshipCoreGeo, a.flagshipGlowMat);
        core.rotation.x = Math.PI / 2;
        core.position.set(x, -1, 18);
        group.add(core);
      });
    } else {
      // 적 전투기 (기수 = -Z, 추진기 = +Z)
      const body = new THREE.Mesh(a.fighterBodyGeo, a.fighterBodyMat);
      body.rotation.x = -Math.PI / 2;
      group.add(body);

      const wings = new THREE.Mesh(a.fighterWingGeo, a.fighterBodyMat);
      wings.position.set(0, 0, 2.2);
      group.add(wings);

      const tail = new THREE.Mesh(a.fighterTailGeo, a.fighterRedMat);
      tail.position.set(0, 1.8, 6.2);
      group.add(tail);

      const thruster = new THREE.Mesh(a.fighterThrusterGeo, a.fighterThrusterMat);
      thruster.position.set(0, 0, 8.2);
      group.add(thruster);
    }

    this.scene.add(group);
    return group;
  }

  spawnExplosion(position, scale = 1.0) {
    const group = new THREE.Group();
    group.position.copy(position);

    const fireball = new THREE.Mesh(
      new THREE.IcosahedronGeometry(6 * scale, 1),
      new THREE.MeshBasicMaterial({
        color: 0xff8c00,
        transparent: true,
        opacity: 0.95
      })
    );
    group.add(fireball);

    const core = new THREE.Mesh(
      new THREE.SphereGeometry(4 * scale, 10, 10),
      new THREE.MeshBasicMaterial({
        color: 0xfff7ed,
        transparent: true,
        opacity: 0.95
      })
    );
    group.add(core);

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(4 * scale, 7 * scale, 24),
      new THREE.MeshBasicMaterial({
        color: 0xfde047,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide
      })
    );
    ring.lookAt(this.camera.position);
    group.add(ring);

    this.scene.add(group);
    this.explosions.push({ group, fireball, core, ring, age: 0, duration: 0.95 * Math.min(scale, 1.5), scale });
  }

  addShake(amount) {
    this.cameraShake = Math.min(1.4, this.cameraShake + amount);
  }

  setCameraMode(mode) {
    this.cameraMode = mode;
    this.jetGroup.visible = mode !== 'cockpit';
    this.cockpitGroup.visible = mode === 'cockpit';
  }

  cycleCameraMode() {
    const order = ['chase', 'cockpit', 'far'];
    const idx = (order.indexOf(this.cameraMode) + 1) % order.length;
    this.setCameraMode(order[idx]);
    return this.cameraMode;
  }

  resetTrails() {
    this.leftTrailPts.length = 0;
    this.rightTrailPts.length = 0;
  }

  /**
   * 새 출격 / 메뉴 복귀 시 잔여 이펙트·GPU 리소스 정리 및 카메라 즉시 스냅
   */
  resetForSortie(aircraft) {
    this.resetTrails();
    this.cameraShake = 0;
    this.sonicBoomTimer = 0;
    if (this.sonicBoomMesh) {
      this.sonicBoomMesh.material.opacity = 0;
    }

    for (let i = 0; i < this.explosions.length; i++) {
      const ex = this.explosions[i];
      this.scene.remove(ex.group);
      ex.fireball.geometry.dispose();
      ex.fireball.material.dispose();
      ex.core.geometry.dispose();
      ex.core.material.dispose();
      ex.ring.geometry.dispose();
      ex.ring.material.dispose();
    }
    this.explosions.length = 0;

    for (let i = 0; i < this.smokeParticles.length; i++) {
      const sp = this.smokeParticles[i];
      this.scene.remove(sp.mesh);
      sp.mesh.material.dispose();
    }
    this.smokeParticles.length = 0;

    if (aircraft) {
      const basis = getAircraftBasis(aircraft.quaternion, this._tmpBasis);
      this._camPos.copy(aircraft.position).addScaledVector(basis.forward, -23).addScaledVector(basis.up, 6.4);
      this._camLook.copy(aircraft.position).addScaledVector(basis.forward, 48).addScaledVector(basis.up, 2.2);
      this.camera.position.copy(this._camPos);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(this._camLook);
    }
  }

  resize() {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    if (w <= 0 || h <= 0) return;
    this.viewportWidth = w;
    this.viewportHeight = h;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);
  }

  /**
   * 3D 월드 및 카메라 전체 동기화 후 렌더링
   */
  updateAndRender(aircraft, combat, dt) {
    const safeDt = Math.min(dt, 0.05);
    this._elapsed += safeDt;

    // 1. 바다 셰이더 및 하늘, 구름, 항모 레이더 애니메이션
    this.oceanMat.uniforms.uTime.value = this._elapsed;
    this.skyDome.position.copy(aircraft.position);
    if (this.carrierRadar) {
      this.carrierRadar.rotation.y += safeDt * 1.8;
    }

    if (this.cloudMesh) {
      for (let i = 0; i < this.clouds.length; i++) {
        const c = this.clouds[i];
        c.x += c.driftSpeed * safeDt;
        if (c.x > 4400) c.x = -4400;
        this._cloudDummy.position.set(c.x, c.y, c.z);
        this._cloudDummy.scale.set(c.sx, c.sy, c.sz);
        this._cloudDummy.updateMatrix();
        this.cloudMesh.setMatrixAt(i, this._cloudDummy.matrix);
      }
      this.cloudMesh.instanceMatrix.needsUpdate = true;
    }

    // 2. 플레이어 전투기 자세/위치/조종면/애프터버너 갱신
    this.jetGroup.position.copy(aircraft.position);
    this.jetGroup.quaternion.copy(aircraft.quaternion);
    this.jetGroup.visible = aircraft.alive && this.cameraMode !== 'cockpit';

    // 보조익 & 승강타 애니메이션
    const ailAngle = aircraft.controlSurface.aileron * 0.42;
    this.leftAileron.rotation.x = -ailAngle;
    this.rightAileron.rotation.x = ailAngle;

    const elevAngle = -aircraft.controlSurface.elevator * 0.36;
    this.leftElevator.rotation.x = elevAngle;
    this.rightElevator.rotation.x = elevAngle;

    // 애프터버너 불꽃 스케일 & 진동
    const flicker = 0.88 + Math.sin(this._elapsed * 48) * 0.14;
    const flameLen = (0.35 + aircraft.throttle * 0.9 + (aircraft.afterburner ? 1.15 : 0)) * flicker;
    for (let i = 0; i < this.afterburners.length; i++) {
      const ab = this.afterburners[i];
      ab.outerFlame.scale.set(aircraft.afterburner ? 1.25 : 0.85, flameLen, aircraft.afterburner ? 1.25 : 0.85);
      ab.outerFlame.position.z = ab.baseZ + 1.5 * flameLen;
      ab.outerFlame.material.color.setHex(aircraft.afterburner ? 0x38bdf8 : 0xff7b24);

      ab.innerCore.scale.set(1, flameLen * 0.85, 1);
      ab.innerCore.position.z = ab.baseZ + 1.1 * flameLen;
    }

    // 음속 돌파 충격파 콘 효과
    if (aircraft.sonicBoomTriggered) {
      this.sonicBoomTimer = 0.65;
      this.addShake(0.65);
    }
    if (this.sonicBoomTimer > 0) {
      this.sonicBoomTimer -= safeDt;
      const p = 1 - Math.max(0, this.sonicBoomTimer / 0.65);
      this.sonicBoomMesh.material.opacity = (1 - p) * 0.65;
      const s = 0.7 + p * 1.45;
      this.sonicBoomMesh.scale.set(s, s, 1 + p * 0.6);
    } else {
      this.sonicBoomMesh.material.opacity = 0;
    }

    // 윙팁 궤적(Contrail) 갱신
    this._updateContrails(aircraft);

    // 3. 전투/미션 엔티티 동기화
    this._syncRings(combat);
    this._syncEnemies(combat);
    this._syncProjectiles(combat);
    this._syncMissiles(combat, safeDt);
    this._updateEffects(safeDt);

    // 4. 동적 카메라 업데이트
    this._updateCamera(aircraft, safeDt);

    // 5. 렌더링
    this.renderer.render(this.scene, this.camera);
  }

  _updateContrails(aircraft) {
    if (!aircraft.alive) return;
    const basis = getAircraftBasis(aircraft.quaternion, this._tmpBasis);
    const leftTip = aircraft.position.clone().addScaledVector(basis.right, -7.2).addScaledVector(basis.forward, -3.1);
    const rightTip = aircraft.position.clone().addScaledVector(basis.right, 7.2).addScaledVector(basis.forward, -3.1);

    this.leftTrailPts.unshift(leftTip);
    this.rightTrailPts.unshift(rightTip);
    if (this.leftTrailPts.length > this.trailLength) this.leftTrailPts.pop();
    if (this.rightTrailPts.length > this.trailLength) this.rightTrailPts.pop();

    const intensity = Math.min(0.75, Math.max(0.08, (aircraft.gForce - 1.1) * 0.22 + (aircraft.afterburner ? 0.45 : 0.12)));
    this.leftTrailLine.material.opacity = intensity;
    this.rightTrailLine.material.opacity = intensity;

    const writeTrail = (line, pts) => {
      const attr = line.geometry.attributes.position;
      for (let i = 0; i < this.trailLength; i++) {
        const pt = pts[Math.min(i, pts.length - 1)] || aircraft.position;
        attr.setXYZ(i, pt.x, pt.y, pt.z);
      }
      attr.needsUpdate = true;
    };

    writeTrail(this.leftTrailLine, this.leftTrailPts);
    writeTrail(this.rightTrailLine, this.rightTrailPts);
  }

  _syncRings(combat) {
    const activeIds = new Set();
    let firstActiveFound = false;

    for (let i = 0; i < combat.rings.length; i++) {
      const r = combat.rings[i];
      if (r.passed) continue;
      activeIds.add(r.id);

      let mesh = this.ringMeshes.get(r.id);
      if (!mesh) {
        const mat = new THREE.MeshBasicMaterial({
          color: 0x38bdf8,
          transparent: true,
          opacity: 0.88
        });
        mesh = new THREE.Mesh(this.ringGeo, mat);
        mesh.position.copy(r.position);
        this.scene.add(mesh);
        this.ringMeshes.set(r.id, mesh);
      }

      const isNext = !firstActiveFound && r.cooldown <= 0;
      if (isNext) firstActiveFound = true;

      mesh.position.copy(r.position);
      mesh.rotation.z = this._elapsed * (isNext ? 1.4 : 0.5);
      mesh.material.color.setHex(isNext ? 0xfacc15 : r.cooldown > 0 ? 0x475569 : 0x38bdf8);
      const pulse = isNext ? 1 + Math.sin(this._elapsed * 6) * 0.06 : 1;
      mesh.scale.setScalar(pulse);
    }

    for (const [id, mesh] of this.ringMeshes.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(mesh);
        mesh.material.dispose();
        this.ringMeshes.delete(id);
      }
    }
  }

  _syncEnemies(combat) {
    const aliveIds = new Set();
    for (let i = 0; i < combat.enemies.length; i++) {
      const e = combat.enemies[i];
      if (!e.alive) continue;
      aliveIds.add(e.id);

      let mesh = this.enemyMeshes.get(e.id);
      if (!mesh) {
        mesh = this._createEnemyMesh(e);
        this.enemyMeshes.set(e.id, mesh);
      }

      mesh.position.copy(e.position);
      if (e.velocity.lengthSq() > 1) {
        // Object3D.lookAt은 +Z 축을 타깃으로 향하게 하므로, -Z 기수 모델은 (pos - vel)을 바라보게 정렬
        this._tmpLookTarget.copy(e.position).sub(e.velocity);
        mesh.lookAt(this._tmpLookTarget);
      }
    }

    for (const [id, mesh] of this.enemyMeshes.entries()) {
      if (!aliveIds.has(id)) {
        this.scene.remove(mesh);
        this.enemyMeshes.delete(id);
      }
    }
  }

  _syncProjectiles(combat) {
    const syncPool = (list, map, geo, mat) => {
      const ids = new Set();
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        ids.add(p.id);
        let mesh = map.get(p.id);
        if (!mesh) {
          mesh = new THREE.Mesh(geo, mat);
          this.scene.add(mesh);
          map.set(p.id, mesh);
        }
        mesh.position.copy(p.position);
        if (p.velocity.lengthSq() > 0.1) {
          mesh.lookAt(p.position.x + p.velocity.x, p.position.y + p.velocity.y, p.position.z + p.velocity.z);
        }
      }
      for (const [id, mesh] of map.entries()) {
        if (!ids.has(id)) {
          this.scene.remove(mesh);
          map.delete(id);
        }
      }
    };

    syncPool(combat.projectiles, this.projectileMeshes, this.boltGeo, this.boltMat);
    syncPool(combat.enemyProjectiles, this.enemyProjectileMeshes, this.enemyBoltGeo, this.enemyBoltMat);
  }

  _syncMissiles(combat, dt) {
    const ids = new Set();
    for (let i = 0; i < combat.missiles.length; i++) {
      const m = combat.missiles[i];
      ids.add(m.id);
      let mesh = this.missileMeshes.get(m.id);
      if (!mesh) {
        mesh = new THREE.Group();
        const body = new THREE.Mesh(this.missileBodyGeo, this.missileBodyMat);
        const flame = new THREE.Mesh(this.missileFlameGeo, this.missileFlameMat);
        flame.position.set(0, 0, 3.1);
        mesh.add(body);
        mesh.add(flame);
        this.scene.add(mesh);
        this.missileMeshes.set(m.id, mesh);
      }

      mesh.position.copy(m.position);
      // 미사일 화염(+Z)이 뒤로, 탄두(-Z)가 진행 방향을 향하도록 (pos - vel) 기준 정렬
      this._tmpLookTarget.copy(m.position).sub(m.velocity);
      mesh.lookAt(this._tmpLookTarget);

      // 미사일 연기 궤적 생성
      if (this.smokeParticles.length < 70 && Math.random() < dt * 36) {
        const smoke = new THREE.Mesh(
          this.smokeGeo,
          new THREE.MeshBasicMaterial({ color: 0xe2e8f0, transparent: true, opacity: 0.55 })
        );
        smoke.position.copy(m.position);
        this.scene.add(smoke);
        this.smokeParticles.push({ mesh: smoke, age: 0, life: 0.75 });
      }
    }

    for (const [id, mesh] of this.missileMeshes.entries()) {
      if (!ids.has(id)) {
        this.scene.remove(mesh);
        this.missileMeshes.delete(id);
      }
    }
  }

  _updateEffects(dt) {
    for (let i = this.explosions.length - 1; i >= 0; i--) {
      const ex = this.explosions[i];
      ex.age += dt;
      const t = ex.age / ex.duration;
      if (t >= 1) {
        this.scene.remove(ex.group);
        ex.fireball.geometry.dispose();
        ex.fireball.material.dispose();
        ex.core.geometry.dispose();
        ex.core.material.dispose();
        ex.ring.geometry.dispose();
        ex.ring.material.dispose();
        this.explosions.splice(i, 1);
        continue;
      }

      const grow = 1 + t * 3.6;
      ex.fireball.scale.setScalar(grow);
      ex.fireball.material.opacity = (1 - t) * 0.9;
      ex.core.scale.setScalar(1 + t * 1.8);
      ex.core.material.opacity = Math.max(0, 1 - t * 1.5);
      ex.ring.scale.setScalar(1 + t * 5.2);
      ex.ring.material.opacity = (1 - t) * 0.75;
      ex.ring.lookAt(this.camera.position);
    }

    for (let i = this.smokeParticles.length - 1; i >= 0; i--) {
      const sp = this.smokeParticles[i];
      sp.age += dt;
      const t = sp.age / sp.life;
      if (t >= 1) {
        this.scene.remove(sp.mesh);
        sp.mesh.material.dispose();
        this.smokeParticles.splice(i, 1);
        continue;
      }
      sp.mesh.scale.setScalar(1 + t * 2.4);
      sp.mesh.material.opacity = (1 - t) * 0.45;
    }
  }

  _updateCamera(aircraft, dt) {
    const basis = getAircraftBasis(aircraft.quaternion, this._tmpBasis);

    // 애프터버너 시 FOV 확장으로 극적인 속도감 연출
    const targetFov = this.cameraMode === 'cockpit'
      ? (aircraft.afterburner ? 76 : 68)
      : (aircraft.afterburner ? 75 : 62);
    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 5.5);
      this.camera.updateProjectionMatrix();
    }

    if (this.cameraMode === 'cockpit') {
      // 1인칭 조종석 시점: 캐노피 내부 조종사 눈 위치
      const eyePos = aircraft.position
        .clone()
        .addScaledVector(basis.up, 0.92)
        .addScaledVector(basis.forward, 2.75);
      this.camera.position.copy(eyePos);
      this.camera.quaternion.copy(aircraft.quaternion);
    } else {
      const distBack = this.cameraMode === 'far' ? 38 : 23;
      const heightUp = this.cameraMode === 'far' ? 10 : 6.4;

      const desiredPos = aircraft.position
        .clone()
        .addScaledVector(basis.forward, -distBack)
        .addScaledVector(basis.up, heightUp);

      // 해수면/지면 아래로 카메라가 파고들지 않도록 보호
      const minCamY = getTerrainHeight(desiredPos.x, desiredPos.z) + 5;
      if (desiredPos.y < minCamY) desiredPos.y = minCamY;

      const desiredLook = aircraft.position
        .clone()
        .addScaledVector(basis.forward, 48)
        .addScaledVector(basis.up, 2.2);

      const smooth = Math.min(1, dt * 8.5);
      this._camPos.lerp(desiredPos, smooth);
      this._camLook.lerp(desiredLook, Math.min(1, dt * 11));

      this.camera.position.copy(this._camPos);
      // 약간의 롤 추종으로 실제 선회 체감 강화
      this.camera.up.lerp(basis.up.clone().lerp(new THREE.Vector3(0, 1, 0), 0.55).normalize(), Math.min(1, dt * 5));
      this.camera.lookAt(this._camLook);
    }

    // 카메라 쉐이크 (폭발, 음속 돌파, 피격, 애프터버너 미세 진동)
    const afterburnerBuzz = aircraft.afterburner ? 0.09 : 0;
    const totalShake = this.cameraShake + afterburnerBuzz;
    if (totalShake > 0.01) {
      this.camera.position.x += (Math.random() - 0.5) * totalShake * 0.9;
      this.camera.position.y += (Math.random() - 0.5) * totalShake * 0.9;
      this.cameraShake = Math.max(0, this.cameraShake - dt * 2.4);
    }
  }

  /**
   * 3D 월드 좌표를 현재 화면 2D 픽셀 좌표로 투영 (HUD 목표 박스/화살표용)
   */
  projectToScreen(worldPos) {
    const v = worldPos.clone().project(this.camera);
    const w = this.viewportWidth || window.innerWidth;
    const h = this.viewportHeight || window.innerHeight;
    return {
      x: (v.x * 0.5 + 0.5) * w,
      y: (-v.y * 0.5 + 0.5) * h,
      inFront: v.z < 1.0 && v.z > -1.0,
      ndcX: v.x,
      ndcY: v.y
    };
  }
}
