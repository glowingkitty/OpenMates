/**
 * One screenshot of a screen, window or tab the user picks in the browser's own dialog
 * (Plus menu "Screen"). The stream is stopped right after the first frame.
 * Returns null when the user cancels the dialog.
 */
export async function captureScreen(): Promise<File | null> {
	let stream: MediaStream;
	try {
		stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
	} catch (err) {
		if (err instanceof DOMException && err.name === 'NotAllowedError') return null;
		throw err;
	}
	try {
		const video = document.createElement('video');
		video.srcObject = stream;
		video.muted = true;
		await video.play();
		const canvas = document.createElement('canvas');
		canvas.width = video.videoWidth;
		canvas.height = video.videoHeight;
		const ctx = canvas.getContext('2d');
		if (!ctx) throw new Error('Screen capture: no drawing context');
		ctx.drawImage(video, 0, 0);
		const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
		if (!blob) throw new Error('Screen capture: the picture could not be made');
		return new File([blob], `screen-${new Date().toISOString().slice(0, 19)}.png`, { type: 'image/png' });
	} finally {
		for (const t of stream.getTracks()) t.stop();
	}
}
