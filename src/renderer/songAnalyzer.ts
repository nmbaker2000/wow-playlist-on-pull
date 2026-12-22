/* Decodes a song and boils it down to a few thousand numbers. src/main/pullFeel/songAnalysis.ts reads them. */

(() => {
  /** Enough for loudness and bass, and it halves the memory a song needs. */
  const SAMPLE_RATE = 24_000;
  const BLOCK_SECONDS = 0.05;
  /** Longer files, such as hour-long mixes, are measured by their first part. */
  const MAX_SECONDS = 720;
  /** Some formats cannot be cut short. This is the longest song that is still decoded whole. */
  const MAX_WHOLE_SECONDS = 2_400;

  async function measure(fileUrl: string) {
    const durationSeconds = await readDuration(fileUrl);
    const song = await decode(fileUrl, durationSeconds);
    if (!song) {
      // It plays, but it is too long to look into. Its start can still be picked by hand.
      return { durationSeconds, blockSeconds: BLOCK_SECONDS, power: [], bass: [], peak: 0 };
    }

    const [left, right, low] = await filterSong(song);
    const blockLength = SAMPLE_RATE * BLOCK_SECONDS;

    let peak = 0;
    for (let channel = 0; channel < song.numberOfChannels; channel += 1) {
      for (const sample of song.getChannelData(channel)) {
        peak = Math.max(peak, Math.abs(sample));
      }
    }

    const power: number[] = [];
    const bass: number[] = [];
    for (let start = 0; start + blockLength <= low.length; start += blockLength) {
      let powerSum = 0;
      let bassSum = 0;
      for (let index = start; index < start + blockLength; index += 1) {
        powerSum += left[index] ** 2 + right[index] ** 2;
        bassSum += low[index] ** 2;
      }
      power.push(powerSum / blockLength);
      bass.push(bassSum / blockLength);
    }

    return { durationSeconds: durationSeconds || song.duration, blockSeconds: BLOCK_SECONDS, power, bass, peak };
  }

  async function decode(fileUrl: string, durationSeconds: number): Promise<AudioBuffer | null> {
    const context = new OfflineAudioContext(1, 1, SAMPLE_RATE);
    const bytes = await (await fetch(fileUrl)).arrayBuffer();
    if (durationSeconds > MAX_SECONDS) {
      const firstPart = bytes.slice(0, Math.floor((bytes.byteLength * MAX_SECONDS) / durationSeconds));
      const song = await context.decodeAudioData(firstPart).catch(() => null);
      if (song || durationSeconds > MAX_WHOLE_SECONDS) {
        return song;
      }
    }
    return context.decodeAudioData(bytes);
  }

  function readDuration(fileUrl: string): Promise<number> {
    return new Promise((resolve, reject) => {
      const audio = new Audio();
      audio.preload = "metadata";
      audio.onloadedmetadata = () => resolve(Number.isFinite(audio.duration) ? audio.duration : 0);
      audio.onerror = () => reject(new Error("This file cannot be played."));
      audio.src = fileUrl;
    });
  }

  /** Left and right weighted for how loud they sound (ITU-R BS.1770), and everything below 150 Hz. */
  async function filterSong(song: AudioBuffer): Promise<Float32Array[]> {
    const context = new OfflineAudioContext(3, song.length, SAMPLE_RATE);
    const source = new AudioBufferSourceNode(context, { buffer: song });
    const stereo = new GainNode(context, { channelCount: 2, channelCountMode: "explicit" });
    const shelf = new BiquadFilterNode(context, { type: "highshelf", frequency: 1682, gain: 4 });
    const rumble = new BiquadFilterNode(context, { type: "highpass", frequency: 38, Q: -6 });
    const low = new BiquadFilterNode(context, { type: "lowpass", frequency: 150 });
    const split = new ChannelSplitterNode(context, { numberOfOutputs: 2 });
    const merge = new ChannelMergerNode(context, { numberOfInputs: 3 });
    source.connect(stereo).connect(shelf).connect(rumble).connect(split);
    split.connect(merge, 0, 0);
    split.connect(merge, 1, 1);
    source.connect(low).connect(merge, 0, 2);
    merge.connect(context.destination);
    source.start();
    const result = await context.startRendering();
    return [0, 1, 2].map((channel) => result.getChannelData(channel));
  }

  Object.assign(window, { songAnalyzer: { measure } });
})();
