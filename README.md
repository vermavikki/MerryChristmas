# MerryChristmas — Live ASCII Video Player

A real-time browser ASCII video player built with **Next.js (App Router)**, **TypeScript**, and **Tailwind CSS**. It converts video frames into live **RGB Color** or **Monochrome** ASCII art directly in the browser using native `<video>` and `<canvas>` APIs.

Repository: https://github.com/vermavikki/MerryChristmas
Live: https://merry-christmas2027.vercel.app/
## Features

- **Live Color & Monochrome ASCII:** Toggle between full-color RGB ASCII and warm monochrome (`#f0dccd`) ASCII in real time.
- **Smooth Controls:** Top-right controls for **RGB/MONO**, **Rotate (0°/90°/180°/270°)**, **Replay Intro**, **Play/Pause**, and **Sound On/Off**.
- **Deterministic 5s Intro Reveal:** Cells pop in smoothly over the first 5 seconds.
- **Live Tuning Drawer:** Append `?tune=1` to the URL (e.g. `http://localhost:3000/?tune=1`) to adjust `cols`, `gamma`, `sharpen`, contrast percentiles, `cropY`, `fit`, `invert`, `color`, and `rotate`, then copy the generated JSX props.

## Getting Started

1. **Install dependencies:**
   ```bash
   pnpm install
   ```

2. **Run the development server:**
   ```bash
   pnpm dev
   ```
   Open [http://localhost:3000](http://localhost:3000) in your browser.

3. **Build for production:**
   ```bash
   pnpm build
   pnpm start
   ```

## How to Use Your Own Video

1. Place your `.mp4` file inside `public/Korean/` (or anywhere under `public/`).
2. Update the `src` prop in `app/page.tsx`:
   ```tsx
   <AsciiRenderer
     src="/Korean/wganda.mp4"
     cols={110}
     fontSize={11}
     ramp=" .:-=+*#%@"
     bg="#050514"
     ink="#f0dccd"
     introSeconds={5.0}
     color
   />
   ```
3. *(Optional)* Open `/?tune=1` in the browser to fine-tune contrast, sharpness, and framing, then click **Copy Props** to paste the settings back into `app/page.tsx`.

## Video Credit

All credit for the video belongs to its respective original owner(s). This project only provides the open-source code for rendering video as live ASCII art in the browser.
