export const VERTEX_SHADER_SOURCE = `#version 300 es
precision highp float;

const vec2 POSITIONS[4] = vec2[4](
  vec2(-1.0, -1.0),
  vec2( 1.0, -1.0),
  vec2(-1.0,  1.0),
  vec2( 1.0,  1.0)
);

out vec2 vScreenUv;

void main() {
  vec2 pos = POSITIONS[gl_VertexID];
  vScreenUv = vec2(pos.x * 0.5 + 0.5, 0.5 - pos.y * 0.5);
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

export const FRAGMENT_SHADER_SOURCE = `#version 300 es
precision highp float;

uniform sampler2D uRefTex;
uniform sampler2D uDistTex;
uniform int uMode;           // 0=wipe, 1=side-by-side, 2=diff-gray, 3=diff-heatmap
uniform float uWipeX;        // 0..1 in screen X
uniform float uZoom;         // 1..16
uniform vec2 uPan;           // pan offset in normalized image coords
uniform float uGain;         // 1..20 residual multiplier
uniform vec2 uCanvasSize;
uniform vec2 uVideoSize;
uniform vec2 uCrosshairUv;   // normalized image uv for linked side-by-side crosshair (-1 if inactive)

in vec2 vScreenUv;
out vec4 fragColor;

vec3 turboColormap(float x) {
  float t = clamp(x, 0.0, 1.0);
  const vec4 kRedVec4 = vec4(0.13572138, 4.61539260, -42.66032258, 132.13108234);
  const vec4 kGreenVec4 = vec4(0.09140261, 2.19418839, 4.84296658, -14.18503333);
  const vec4 kBlueVec4 = vec4(0.10667330, 12.64194608, -60.58204836, 110.36276771);
  const vec2 kRedVec2 = vec2(-152.94239396, 59.28637943);
  const vec2 kGreenVec2 = vec2(4.27729857, 2.82956604);
  const vec2 kBlueVec2 = vec2(-89.90310912, 27.34824973);

  vec4 v4 = vec4(1.0, t, t * t, t * t * t);
  vec2 v2 = v4.zw * v4.z;
  return clamp(vec3(
    dot(v4, kRedVec4) + dot(v2, kRedVec2),
    dot(v4, kGreenVec4) + dot(v2, kGreenVec2),
    dot(v4, kBlueVec4) + dot(v2, kBlueVec2)
  ), 0.0, 1.0);
}

vec2 fitUv(vec2 viewportUv, vec2 viewportSize, vec2 videoSize) {
  float vpAspect = viewportSize.x / max(1.0, viewportSize.y);
  float vidAspect = videoSize.x / max(1.0, videoSize.y);
  vec2 centered = viewportUv - 0.5;
  if (vpAspect > vidAspect) {
    centered.x *= vpAspect / vidAspect;
  } else {
    centered.y *= vidAspect / vpAspect;
  }
  return centered / max(0.5, uZoom) + 0.5 - uPan;
}

bool inBounds(vec2 uv) {
  return uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0;
}

void main() {
  vec3 bg = vec3(0.035, 0.051, 0.078);

  if (uMode == 1) {
    // Side-by-side synchronized split view
    float dividerHalf = 1.0 / max(1.0, uCanvasSize.x);
    if (abs(vScreenUv.x - 0.5) < dividerHalf) {
      fragColor = vec4(0.024, 0.714, 0.831, 1.0);
      return;
    }
    bool isLeft = vScreenUv.x < 0.5;
    vec2 halfUv = vec2(isLeft ? vScreenUv.x * 2.0 : (vScreenUv.x - 0.5) * 2.0, vScreenUv.y);
    vec2 halfSize = vec2(uCanvasSize.x * 0.5, uCanvasSize.y);
    vec2 uv = fitUv(halfUv, halfSize, uVideoSize);
    if (!inBounds(uv)) {
      fragColor = vec4(bg, 1.0);
      return;
    }
    vec3 col = isLeft ? texture(uRefTex, uv).rgb : texture(uDistTex, uv).rgb;

    // Synchronized crosshair overlay
    if (uCrosshairUv.x >= 0.0) {
      vec2 deltaPx = abs(uv - uCrosshairUv) * uVideoSize * uZoom;
      if ((deltaPx.x < 1.2 && deltaPx.y < 14.0) || (deltaPx.y < 1.2 && deltaPx.x < 14.0)) {
        col = mix(col, vec3(0.024, 0.714, 0.831), 0.85);
      }
    }
    fragColor = vec4(col, 1.0);
    return;
  }

  vec2 uv = fitUv(vScreenUv, uCanvasSize, uVideoSize);
  if (!inBounds(uv)) {
    fragColor = vec4(bg, 1.0);
    return;
  }

  vec3 refCol = texture(uRefTex, uv).rgb;
  vec3 distCol = texture(uDistTex, uv).rgb;

  if (uMode == 0) {
    // Curtain wipe
    float pxDist = abs(vScreenUv.x - uWipeX) * uCanvasSize.x;
    if (pxDist < 1.25) {
      fragColor = vec4(0.024, 0.714, 0.831, 1.0);
      return;
    }
    fragColor = vec4(vScreenUv.x < uWipeX ? refCol : distCol, 1.0);
    return;
  }

  vec3 diff = abs(refCol - distCol);
  float lumaDiff = dot(diff, vec3(0.299, 0.587, 0.114)) * uGain;

  if (uMode == 2) {
    // Grayscale amplified residual
    float g = clamp(lumaDiff, 0.0, 1.0);
    fragColor = vec4(vec3(g), 1.0);
    return;
  }

  // Turbo false-color heatmap
  fragColor = vec4(turboColormap(lumaDiff), 1.0);
}
`;
