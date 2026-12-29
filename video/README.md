# How the videos are made

These scripts record the real live site in Chromium. Nothing on the page is mocked: drills run on the server while the camera is on, and the footage is not cut or sped up. The pointer, the amber outline and the caption bar are added for the viewer.

- `lines.json`: the narration.
- `plan-pitch.cjs`, `plan-walkthrough.cjs`: what happens on screen during each line.
- `align.py`: finds when each line starts in the voice file.
- `rec.cjs`: records the site, following the timing of the voice.
- `build.py`: puts the footage, voice and captions together as a 1920 × 1080 MP4.

The voice is an ElevenLabs AI voice ("Alice"). Recording needs Playwright, ffmpeg and a folder outside the repo to work in.
