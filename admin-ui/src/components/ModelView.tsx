import { Center, Loader, Stack, Text } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

// A .glb turning on a clear background: drag to rotate, scroll or pinch to zoom. Loaded only when a 3D view is opened
// (three.js is in this chunk). It turns slowly until touched, unless the system asks for less motion.
export default function ModelView({ src, label, height = 340 }: { src: string; label: string; height?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | string>('loading');

  useEffect(() => {
    const host = box.current;
    if (!host) return undefined;
    setState('loading');
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      setState('This browser cannot show 3D. Switch to the photo.');
      return undefined;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.touchAction = 'none';
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = env.texture;
    scene.environmentIntensity = 0.85;
    const top = new THREE.DirectionalLight(0xffffff, 1.4);
    top.position.set(2, 6, 3);
    scene.add(top);
    const camera = new THREE.PerspectiveCamera(28, 1, 0.05, 500);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.enablePan = false;
    controls.maxPolarAngle = Math.PI * 0.52; // never from underneath
    controls.autoRotate = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    controls.autoRotateSpeed = 0.8;
    const stop = () => { controls.autoRotate = false; };
    controls.addEventListener('start', stop);

    let radius = 1;
    let gone = false;
    const fit = () => {
      const w = host.clientWidth || 1;
      renderer.setSize(w, height);
      camera.aspect = w / height;
      camera.updateProjectionMatrix();
    };
    // Far enough that the whole thing fits, whichever of width or height is the tighter one.
    const frame = () => {
      const v = THREE.MathUtils.degToRad(camera.fov) / 2;
      const h = Math.atan(Math.tan(v) * camera.aspect);
      const d = (radius / Math.sin(Math.min(h, v * 1.55))) * 0.92;
      camera.position.set(d * 0.72, d * 0.2, d * 0.66);
      controls.target.set(0, 0, 0);
      controls.minDistance = radius * 1.4;
      controls.maxDistance = d * 1.8;
      controls.update();
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(host);

    new GLTFLoader().load(src, (gltf) => {
      if (gone) return;
      const model = gltf.scene;
      const size = new THREE.Box3().setFromObject(model);
      const mid = size.getCenter(new THREE.Vector3());
      const dim = size.getSize(new THREE.Vector3());
      model.position.sub(mid);
      radius = dim.length() / 2 || 1;
      scene.add(model);
      // A soft shadow under it, so it sits on something.
      const c = document.createElement('canvas');
      c.width = c.height = 128;
      const g = c.getContext('2d')!;
      const fade = g.createRadialGradient(64, 64, 8, 64, 64, 64);
      fade.addColorStop(0, 'rgba(0,0,0,0.55)');
      fade.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = fade;
      g.fillRect(0, 0, 128, 128);
      const shadow = new THREE.Mesh(new THREE.PlaneGeometry(dim.x * 1.35, dim.z * 1.35), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }));
      shadow.rotation.x = -Math.PI / 2;
      shadow.position.y = -dim.y / 2;
      scene.add(shadow);
      frame();
      setState('ready');
    }, undefined, () => { if (!gone) setState('Could not load the 3D model.'); });

    renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });

    return () => {
      gone = true;
      renderer.setAnimationLoop(null);
      watch.disconnect();
      controls.dispose();
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        for (const mat of ([] as THREE.Material[]).concat(m.material ?? [])) {
          for (const value of Object.values(mat)) if (value instanceof THREE.Texture) value.dispose();
          mat.dispose();
        }
      });
      env.dispose();
      pmrem.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [src, height]);

  return (
    <div style={{ position: 'relative', width: '100%', minHeight: height }}>
      <div ref={box} role="img" aria-label={label} style={{ width: '100%', cursor: 'grab' }} />
      {state !== 'ready' && (
        <Center style={{ position: 'absolute', inset: 0 }}>
          {state === 'loading' ? <Stack align="center" gap={6}><Loader size="sm" /><Text size="xs" c="dimmed">Loading 3D model</Text></Stack> : <Text size="sm" c="dimmed">{state}</Text>}
        </Center>
      )}
    </div>
  );
}
