type Point = { x: number; y: number; z: number };

export type Camera2D = { center: { x: number; y: number }; zoom: number; minZoom: number; fitZoom?: number };
export type Camera3D = { eye: Point; target: Point };
export type MapView = { mode: "2d"; camera?: Camera2D } | { mode: "3d"; camera?: Camera3D };
