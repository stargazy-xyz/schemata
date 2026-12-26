import { getTableNoteHeight, type DiagramTableLayout } from './dbml-diagram-layout';
import { zoomViewBox, type DiagramViewBox } from './diagram-palette';

type TableBounds = DiagramTableLayout & { note: string };

export function fitDiagram(tables: TableBounds[], width: number, height: number): DiagramViewBox {
	const padding = 20;
	const controls = Math.min(64, Math.floor(height / 3));
	const left = Math.min(...tables.map((t) => t.x));
	const top = Math.min(...tables.map((t) => t.y));
	const right = Math.max(...tables.map((t) => t.x + t.width));
	const bottom = Math.max(...tables.map((t) => t.y + t.height + getTableNoteHeight(t.note)));
	const scale = Math.max(
		1,
		(right - left) / Math.max(1, width - 2 * padding),
		(bottom - top) / Math.max(1, height - 2 * padding - controls)
	);
	return {
		x: (left + right - width * scale) / 2,
		y: (top + bottom - (height - controls) * scale) / 2,
		w: width * scale,
		h: height * scale
	};
}

export interface TouchPoint {
	x: number;
	y: number;
}

export function moveDiagram(
	box: DiagramViewBox,
	width: number,
	from: TouchPoint,
	to: TouchPoint,
	anchor?: TouchPoint
): DiagramViewBox {
	const distance = (a: TouchPoint, b: TouchPoint) => Math.hypot(a.x - b.x, a.y - b.y);
	if (!anchor) {
		return {
			...box,
			x: box.x + ((from.x - to.x) * box.w) / width,
			y: box.y + ((from.y - to.y) * box.w) / width
		};
	}
	const previous = distance(anchor, from);
	const current = distance(anchor, to);
	if (!previous || !current) return box;
	const zoomed = zoomViewBox(box, previous / current, width);
	// 指を横に動かしながら拡大しても、2本の指の中点が図の同じ位置を指すようにする。
	return {
		...zoomed,
		x: box.x + ((from.x + anchor.x) * box.w - (to.x + anchor.x) * zoomed.w) / (2 * width),
		y: box.y + ((from.y + anchor.y) * box.w - (to.y + anchor.y) * zoomed.w) / (2 * width)
	};
}
