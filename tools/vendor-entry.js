// Entry point for the vendored three.js bundle (see tools/build-vendor.mjs).
// Everything the game needs from three.js is re-exported from one file so the
// game can run from any static host with no build step and no CDN.
export * from 'three';
export { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
export { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
export * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
