/** The main colour of a small icon, for the ground it stands on. */
const SIZE = 16;

/** The average of its coloured points; '' for an icon in black, white or grey. */
export function colourOf(icon: HTMLImageElement): string {
	const canvas = document.createElement('canvas');
	canvas.width = canvas.height = SIZE;
	const ctx = canvas.getContext('2d');
	if (!ctx) return '';
	ctx.drawImage(icon, 0, 0, SIZE, SIZE);
	return averageColour(ctx.getImageData(0, 0, SIZE, SIZE).data);
}

export function averageColour(points: Uint8ClampedArray): string {
	const sum = [0, 0, 0];
	let weight = 0;
	for (let i = 0; i < points.length; i += 4) {
		const rgb = [points[i], points[i + 1], points[i + 2]];
		const strength = ((Math.max(...rgb) - Math.min(...rgb)) / 255) * (points[i + 3] / 255);
		if (strength < 0.15) continue;
		rgb.forEach((v, k) => (sum[k] += v * strength));
		weight += strength;
	}
	return weight ? `rgb(${sum.map((v) => Math.round(v / weight)).join(', ')})` : '';
}
