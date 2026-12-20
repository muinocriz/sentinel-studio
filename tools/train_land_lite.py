"""Fit experimental RGBN x3 models from 30 m Landsat observations, no paired 10 m targets."""
import argparse
import copy
import hashlib
import json
import re
from pathlib import Path

import numpy as np
import tifffile
import torch
from torch import nn
from torch.nn import functional as F

# lopmaybay/HP-Landsat5789-Sentinel2, revision 6c89565fcb42f05655e39eb6f36bae90fca38dff.
SOURCES = {
    "LT05": "c686b00e751fb2f29d675381073aa5a49f21523680a58bfb901914b048fca761",
    "LE07": "f925d4bb03618ab0fb0807cbaf25d193d32eb7cb46da8b8e62b89a839c8ee9c0",
    "LC08": "df8b718ef5f7b0dbe0ec455fd44ec801e8c1b5f0b5012ef776042a92e8c52eb9",
    "LC09": "acacfdba1b9c392eda328d4db2c42fd5bc278947f5020eff5f7330aaf58b65ca",
}


class SmallRGBN(nn.Module):
    def __init__(self):
        super().__init__()
        self.net = nn.Sequential(nn.Conv2d(4, 16, 3, padding=1), nn.ReLU(),
                                 nn.Conv2d(16, 16, 3, padding=1), nn.ReLU(),
                                 nn.Conv2d(16, 36, 3, padding=1), nn.PixelShuffle(3))
        nn.init.zeros_(self.net[-2].weight)
        nn.init.zeros_(self.net[-2].bias)

    def forward(self, x):
        base = F.interpolate(x, scale_factor=3, mode="bilinear", align_corners=False)
        correction = self.net(5 * x) * .1
        return base + correction.clamp(-.035, .035)


def scene(folder, sensor):
    path, = folder.glob(f"LANDSAT_{sensor}_C02_T1_L2_*.tif")
    if hashlib.sha256(path.read_bytes()).hexdigest() != SOURCES[sensor]:
        raise ValueError(f"Unexpected training source: {path.name}")
    with tifffile.TiffFile(path) as src:
        page = src.pages[0]
        keys = re.findall('role="description">([^<]+)', page.tags[42112].value)
        values = page.asarray()
    bands = [4, 3, 2, 5] if sensor.startswith("LC") else [3, 2, 1, 4]
    dn = values[:, :, [keys.index(f"SR_B{i}") for i in bands]]
    qa = values[:, :, keys.index("QA_PIXEL")]
    valid = np.isfinite(qa) & ((np.nan_to_num(qa).astype(np.uint16) & 63) == 0)
    valid &= values[:, :, keys.index("QA_RADSAT")] == 0
    valid &= np.all((dn >= 7273) & (dn <= 43636), axis=2)
    rgbn = np.where(valid[:, :, None], dn * .0000275 - .2, 0)
    return torch.from_numpy(rgbn.transpose(2, 0, 1).copy()), torch.from_numpy(valid)


def fit(model, scenes, steps, rate):
    opt = torch.optim.AdamW(model.parameters(), lr=rate)
    rng = np.random.default_rng(42)
    for step in range(steps):
        samples, masks = [], []
        for _ in range(128):
            img, mask = scenes[rng.integers(len(scenes))]
            y, x = rng.integers([0, 0], np.array(mask.shape) - 95)
            crop = mask[y:y+96, x:x+96]
            if crop.float().mean() < .9:
                continue
            rot = int(rng.integers(4))
            samples.append(img[:, y:y+96, x:x+96].rot90(rot, (1, 2)))
            masks.append(crop.rot90(rot, (0, 1)))
            if len(samples) == 8:
                break
        if not samples:
            raise ValueError("Insufficient cloud-free pixels")
        target = torch.stack(samples)
        valid = torch.stack(masks)[:, None]
        # Reject low-resolution neighborhoods touched by missing or cloudy pixels.
        bad = F.max_pool2d((~valid).float(), 3, 3)
        keep = F.max_pool2d(bad, 7, 1, 3) == 0
        keep[:, :, :3, :] = keep[:, :, -3:, :] = False
        keep[:, :, :, :3] = keep[:, :, :, -3:] = False
        keep = keep.repeat_interleave(3, 2).repeat_interleave(3, 3)
        if not keep.any():
            continue
        pred = model(F.avg_pool2d(target, 3, 3))
        loss = ((pred - target).abs() * keep).sum() / (keep.sum() * 4)
        opt.zero_grad(set_to_none=True)
        loss.backward()
        nn.utils.clip_grad_norm_(model.parameters(), 1, error_if_nonfinite=True)
        opt.step()
        if step % 100 == 0:
            print(step, "training MAE", float(loss.detach()), flush=True)
    if not opt.state:
        raise ValueError("No valid training batches")
    return model


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("sources", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(exist_ok=False, parents=True)
    torch.manual_seed(42)
    torch.set_num_threads(3)
    data = {key: scene(args.sources, key) for key in SOURCES}
    base = fit(SmallRGBN(), list(data.values()), 600, .001)
    manifest = {}
    for name, sensors in [("L5", ["LT05"]), ("L7", ["LE07"]), ("OLI", ["LC08", "LC09"])]:
        model = fit(copy.deepcopy(base), [data[k] for k in sensors], 160, .00015)
        path = args.output / f"landsat-{name.lower()}-x3.onnx"
        torch.onnx.export(model.eval(), torch.zeros(1, 4, 128, 128), str(path),
                          opset_version=17, dynamo=False, input_names=["rgbn"], output_names=["sr"])
        manifest[name] = dict(file=path.name, size=path.stat().st_size,
                              digest=hashlib.sha256(path.read_bytes()).hexdigest())
    (args.output / "registry.json").write_text(json.dumps(manifest, indent=2) + "\n")


if __name__ == "__main__":
    main()
