import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

/** Data URL budget for the quote picture: the hotel refuses request bodies from about 5 MB (docs/deploy.md). */
export const SNAPSHOT_MAX_CHARS = 700_000;

/** three.js view of pre-built GLBs. Keeps the last model on screen until the next one has loaded. */
export class Viewer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
  private controls: OrbitControls;
  private loader = new GLTFLoader();
  private cache = new Map<string, Promise<THREE.Group>>();
  private current: THREE.Object3D | null = null;
  private latest = '';
  private framed = false;

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    host.appendChild(this.renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.background = new THREE.Color(0xf4f4f2);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(4, 64), new THREE.MeshStandardMaterial({ color: 0xe6e6e2, roughness: 1 }));
    floor.rotation.x = -Math.PI / 2;
    this.scene.add(floor);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.05;
    this.camera.position.set(2.2, 1.6, 2.4);

    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    this.renderer.setAnimationLoop(() => {
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    });
  }

  async show(url: string): Promise<void> {
    this.latest = url;
    let p = this.cache.get(url);
    if (!p) {
      p = this.loader.loadAsync(url).then((g) => g.scene);
      this.cache.set(url, p);
      p.catch(() => this.cache.delete(url));
    }
    const model = await p;
    if (this.latest !== url) return; // a newer choice arrived while loading
    if (this.current) this.scene.remove(this.current);
    this.current = model;
    this.scene.add(model);
    if (!this.framed) this.frame(model);
  }

  /**
   * JPEG data URL of the current view for the quote PDF: at most 1200 px wide and `maxChars` long,
   * lowering quality, then size, until it fits; null when there is no model or it cannot fit.
   */
  snapshot(maxChars = SNAPSHOT_MAX_CHARS): string | null {
    if (!this.current) return null;
    this.renderer.render(this.scene, this.camera);
    const src = this.renderer.domElement;
    for (let width = Math.min(1200, src.width); width >= 300; width = Math.round(width * 0.75)) {
      const out = document.createElement('canvas');
      out.width = width;
      out.height = Math.round(src.height * (width / src.width));
      out.getContext('2d')!.drawImage(src, 0, 0, out.width, out.height);
      for (const quality of [0.85, 0.7, 0.55]) {
        const url = out.toDataURL('image/jpeg', quality);
        if (url.length <= maxChars) return url;
      }
    }
    return null;
  }

  private frame(obj: THREE.Object3D): void {
    const box = new THREE.Box3().setFromObject(obj);
    const size = box.getSize(new THREE.Vector3()).length();
    const center = box.getCenter(new THREE.Vector3());
    this.controls.target.copy(center);
    this.camera.position.copy(center).add(new THREE.Vector3(0.9, 0.6, 1).normalize().multiplyScalar(size * 1.4));
    this.framed = true;
  }

  private resize(): void {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(h, 1);
    this.camera.updateProjectionMatrix();
  }
}
