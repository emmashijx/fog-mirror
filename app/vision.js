import { FaceLandmarker, FilesetResolver, GestureRecognizer, HandLandmarker } from './vendor/vision_bundle.mjs';


export async function createVision(mode = 'enhanced') {
  const enhanced = import.meta.release || mode === 'enhanced' || mode === 'fah-face';
  const asset = name => new URL('./vendor/' + name, import.meta.url).href;
  const fileset = await FilesetResolver.forVisionTasks(asset('wasm'));
  const face = await FaceLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: asset('face_landmarker.task'), delegate: 'CPU' },
    runningMode: 'VIDEO',
    numFaces: 1,
    outputFaceBlendshapes: enhanced,
  });
  let hand;
  try {
    if (import.meta.release || mode !== 'fah-face') {
      const handModel = !import.meta.release && !enhanced ? HandLandmarker : GestureRecognizer;
      const modelAsset = !import.meta.release && !enhanced ? 'hand_landmarker.task' : 'gesture_recognizer.task';
      hand = await handModel.createFromOptions(fileset, {
        baseOptions: {
          modelAssetPath: asset(modelAsset),
          delegate: 'CPU',
        },
        runningMode: 'VIDEO',
        numHands: 1,
      });
    }
  } catch (error) {
    face.close();
    throw error;
  }
  let lastFaceAt = -Infinity;
  return {
    detect(frame, timestamp) {
      const handResult = !hand ? {} :
        !import.meta.release && !enhanced ? hand.detectForVideo(frame, timestamp) : hand.recognizeForVideo(frame, timestamp);
      // Prioritize fingertip samples during writing. A skipped face sample
      // is not a closed mouth, and must never extend an old breath.
      const faceSkipped = Boolean(handResult.landmarks?.[0]) && timestamp - lastFaceAt < 110;
      const faceResult = faceSkipped ? null : face.detectForVideo(frame, timestamp);
      if (!faceSkipped) lastFaceAt = timestamp;
      const landmarks = faceResult?.faceLandmarks[0];
      const category = handResult.gestures?.[0]?.[0];
      return {
        faceSkipped,
        face: landmarks ? Object.fromEntries([13, 14, 61, 291].map(i => [i, landmarks[i]])) : null,
        hand: handResult.landmarks?.[0] ?? null,
        handWorld: handResult.worldLandmarks?.[0] ?? null,
        handedness: handResult.handedness?.[0]?.[0] ? {
          name: handResult.handedness[0][0].categoryName, score: handResult.handedness[0][0].score,
        } : null,
        gesture: category ? { name: category.categoryName, score: category.score } : null,
        expressions: enhanced && faceResult ? Object.fromEntries((faceResult.faceBlendshapes[0]?.categories ?? [])
          .map(category => [category.categoryName, category.score])) : null,
      };
    },
    close() {
      face.close();
      hand?.close();
    },
  };
}
