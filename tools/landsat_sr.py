"""Offline RGBN x3 checkpoint export and paired fine-tuning. No network I/O."""
from argparse import ArgumentParser
import hashlib
from importlib import import_module
import json
from pathlib import Path

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F


class ResidualRGBN(nn.Module):
    """Small fallback architecture for training from licensed paired data."""
    def __init__(self):
        super().__init__()
        self.detail = nn.Sequential(
            nn.Conv2d(4, 32, 3, padding=1), nn.ReLU(),
            nn.Conv2d(32, 32, 3, padding=1), nn.ReLU(),
            nn.Conv2d(32, 36, 3, padding=1), nn.PixelShuffle(3))
        nn.init.zeros_(self.detail[-2].weight)
        nn.init.zeros_(self.detail[-2].bias)

    def forward(self, x):
        return F.interpolate(x, scale_factor=3, mode="bilinear",
                             align_corners=False) + self.detail(x)


class Reflectance(nn.Module):
    """Expose physical RGBN reflectance, regardless of checkpoint units."""
    def __init__(self, net, config):
        super().__init__()
        self.net = net
        for key in ("input_scale", "input_bias", "output_scale", "output_bias"):
            t = torch.tensor(config[key], dtype=torch.float32).reshape(1, 4, 1, 1)
            if not torch.isfinite(t).all() or ("scale" in key and (t == 0).any()):
                raise ValueError("Invalid channel calibration: " + key)
            self.register_buffer(key, t)

    def forward(self, x):
        y = self.net(x * self.input_scale + self.input_bias)
        return y * self.output_scale + self.output_bias


def build(config, checkpoint):
    factory = config["factory"]
    if factory == "residual_rgbn":
        net = ResidualRGBN()
    else:
        module, name = factory.split(":")
        net = getattr(import_module(module), name)(**config["kwargs"])
    if checkpoint:
        state = torch.load(checkpoint, map_location="cpu", weights_only=True)
        for key in config.get("state_path", []):
            state = state[key]
        prefix = config.get("prefix", "")
        if prefix and not all(k.startswith(prefix) for k in state):
            raise ValueError("Checkpoint prefix mismatch")
        net.load_state_dict({k.removeprefix(prefix): v for k, v in state.items()}, strict=True)
    return Reflectance(net, config)


def pair(path, sensor):
    with np.load(path, allow_pickle=False) as data:
        if str(data["sensor"].item()) != sensor:
            raise ValueError(f"{path}: sensor mismatch")
        x, y = (torch.tensor(data[k], dtype=torch.float32) for k in ("lr", "hr"))
        if x.shape != (4, 128, 128) or y.shape != (4, 384, 384):
            raise ValueError(f"{path}: invalid RGBN patch dimensions")
        mask = torch.tensor(data["valid"], dtype=torch.bool)
        if mask.shape != (384, 384):
            raise ValueError(f"{path}: invalid mask")
        mask &= torch.isfinite(y).all(dim=0)
        mask &= torch.isfinite(x).all(dim=0).repeat_interleave(3, 0).repeat_interleave(3, 1)
        if not mask.any():
            raise ValueError(f"{path}: no valid pairs")
        return x.nan_to_num(0, 0, 0), y.nan_to_num(0, 0, 0), mask


def train(model, args):
    files = sorted(args.pairs.glob("*.npz"))
    if not files or args.epochs < 1 or not 0 < args.lr <= .01:
        raise ValueError("Supply training pairs and valid epochs and learning rate")
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model.to(device).train()
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr)
    for epoch in range(args.epochs):
        for i in torch.randperm(len(files)).tolist():
            x, y, mask = (t.to(device) for t in pair(files[i], args.sensor))
            optimizer.zero_grad(set_to_none=True)
            output = model(x.unsqueeze(0))
            if output.shape != (1, 4, 384, 384):
                raise ValueError("Expected 4-band x3 output")
            loss = F.l1_loss(output[0][:, mask], y[:, mask])
            if not torch.isfinite(loss):
                raise ValueError("Non-finite training loss")
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()
        tmp = args.out / "epoch.tmp"
        torch.save(model.net.state_dict(), tmp)
        tmp.replace(args.out / "latest.pt")
        print(f"{args.sensor}: saved epoch {epoch+1}/{args.epochs}", flush=True)


def main():
    cli = ArgumentParser()
    cli.add_argument("config", type=Path)
    cli.add_argument("out", type=Path)
    cli.add_argument("--checkpoint", type=Path)
    cli.add_argument("--pairs", type=Path)
    cli.add_argument("--sensor", choices=["L4", "L5", "L7", "L8", "L9"], required=True)
    cli.add_argument("--epochs", type=int, default=5)
    cli.add_argument("--lr", type=float, default=1e-5)
    args = cli.parse_args()
    cfg = json.loads(args.config.read_text(encoding="utf8"))
    if not args.checkpoint and (not args.pairs or cfg["factory"] != "residual_rgbn"):
        cli.error("A trained checkpoint is required except for new residual_rgbn training")
    torch.manual_seed(42)
    model = build(cfg, args.checkpoint)
    args.out.mkdir(parents=True, exist_ok=False)
    reuse = dict(cfg, state_path=[], prefix="") if args.pairs else cfg
    (args.out / "config.json").write_text(json.dumps(reuse, indent=2), encoding="utf8")
    if args.pairs:
        train(model, args)
    target = args.out / (args.sensor + "-rgbn-x3.onnx")
    torch.onnx.export(model.cpu().eval(), (torch.zeros(1, 4, 128, 128),),
                      str(target), input_names=["rgbn"], output_names=["sr"],
                      opset_version=17, dynamo=False, external_data=False)
    record = {"sensor": args.sensor, "sha256": hashlib.sha256(target.read_bytes()).hexdigest(),
              "size": target.stat().st_size, "source": cfg["factory"],
              "fine_tuned": bool(args.pairs and args.checkpoint), "verified": False}
    (args.out / "manifest.json").write_text(json.dumps(record, indent=2), encoding="utf8")


if __name__ == "__main__":
    main()
