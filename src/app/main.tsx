import {setWorkerUrl} from 'maplibre-gl';
import {createRoot} from 'react-dom/client';
import {App} from './App';
import './styles.css';

// MapLibre worker 从 public/ 提供（Vite 与 Remotion 渲染共用同一份）
setWorkerUrl('/maplibre-gl-worker.mjs');
// 预览阶段也走本机瓦片缓存代理，这样导出时可直接命中预览已下载的瓦片
(globalThis as {__CRS_TILE_BASE__?: string}).__CRS_TILE_BASE__ = window.location.origin;

createRoot(document.getElementById('root')!).render(<App />);
