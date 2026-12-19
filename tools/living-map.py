"""Build public/media/living.webp, the map that brings the elephant photo to life.

Three grey pictures side by side, each the photo's shape at a quarter of its size:
  1. depth: white is near, black is far (measured by Depth Anything V2 Small, Apache 2.0)
  2. what the wind and the elephant move, and how far: ears (0 at the head, 1 at the tip), the umbrella, the palm
  3. the cloth's swaying hem

usage: python tools/living-map.py depth.npy public/media/living.webp
depth.npy is the model's output for aarattu-2244.jpg, scaled to 0..1. Needs numpy and opencv.
"""
import sys

import cv2
import numpy as np

PW, PH = 2244, 2808      # the photo
W, H = PW // 4, PH // 4

depth = cv2.resize(np.load(sys.argv[1]), (W, H), interpolation=cv2.INTER_CUBIC).clip(0, 1)
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32) * 4


def region(points):
    m = np.zeros((H, W), np.uint8)
    cv2.fillPoly(m, [(np.array(points) / 4).round().astype(np.int32)], 255)
    return m.astype(np.float32) / 255


def soften(m, grow, blur):
    """grow the shape past its edge, then blur: the edge itself moves as one piece, and only what's behind it stretches"""
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * grow + 1, 2 * grow + 1))
    return cv2.GaussianBlur(cv2.dilate(m, k), (0, 0), blur)


# near things a little bigger than they are, so their edges stay crisp when the view shifts
d = soften(depth.astype(np.float32), 2, 1.6)

ear_l = region([(465, 1885), (540, 1780), (640, 1640), (700, 1575), (750, 1650), (760, 1725), (890, 1690), (925, 1760), (930, 2060), (900, 2075), (800, 2005), (640, 1935), (520, 1910)])
ear_r = region([(1920, 1795), (1890, 1815), (1700, 1955), (1540, 2065), (1440, 2050), (1440, 1850), (1520, 1720), (1680, 1695), (1670, 1610), (1730, 1585), (1805, 1615), (1870, 1700)])
ears = ear_l * np.clip((935 - xx) / 470, 0, 1) ** 1.25 + ear_r * np.clip((xx - 1435) / 485, 0, 1) ** 1.25
umbrella = np.maximum(region([(690, 190), (740, 110), (940, 20), (1120, 100), (1185, 190), (1160, 240), (1020, 275), (860, 275), (740, 240)]),
                      region([(915, 250), (985, 250), (985, 600), (920, 600)])) * np.clip((610 - yy) / 590, 0, 1)
palm = np.exp(-(((xx - 590) / 230) ** 2 + ((yy - 540) / 170) ** 2) * 1.6) * (1 - np.clip((d - 0.15) / 0.2, 0, 1)) * np.clip((yy - 300) / 60, 0, 1)
move = np.maximum(np.maximum(soften(ears, 8, 8), soften(umbrella, 4, 3)), palm)

cloth = region([(800, 1470), (1570, 1470), (1690, 1640), (1600, 1725), (1440, 1630), (940, 1640), (800, 1735), (725, 1690)])
cloth *= np.clip((yy - 1470) / 190, 0, 1)
hem = soften(cloth, 3, 4)

atlas = (np.hstack([d, move, hem]).clip(0, 1) * 255).round().astype(np.uint8)
ok, buf = cv2.imencode('.webp', cv2.cvtColor(atlas, cv2.COLOR_GRAY2BGR), [cv2.IMWRITE_WEBP_QUALITY, 86])
buf.tofile(sys.argv[2])
print(atlas.shape, round(len(buf) / 1024), 'KB')
