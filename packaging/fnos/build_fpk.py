#!/usr/bin/env python3
"""Build the fnOS package from the tested TypeScript production distribution."""
import argparse
import hashlib
import json
import math
import pathlib
import shutil
import struct
import subprocess
import tempfile
import zlib

ROOT = pathlib.Path(__file__).resolve().parents[2]
NAME = "CircuitJSAgent"
VERSION = "0.1.8"
PREFIX = "/app/" + NAME

def write_text(root, rel, value, executable=False):
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(value, encoding="utf-8")
    p.chmod(0o755 if executable else 0o644)

def write_json(root, rel, value):
    write_text(root, rel, json.dumps(value, ensure_ascii=False, indent=2) + "\n")

def icon(size):
    # Original simple circuit icon; no external graphics or dependencies.
    segments = [(18,32,30,32),(30,32,34,24),(34,24,40,40),(40,40,46,24),(46,24,50,32),(50,32,57,32),
                (18,32,18,49),(18,49,57,49),(57,49,57,32)]
    def distance(x,y,a,b,c,d):
        dx,dy=c-a,d-b
        t=max(0,min(1,((x-a)*dx+(y-b)*dy)/(dx*dx+dy*dy)))
        return math.hypot(x-a-t*dx,y-b-t*dy)
    pixels=[]
    for j in range(size):
        row=bytearray([0])
        for i in range(size):
            x,y=(i+.5)*64/size,(j+.5)*64/size
            rounded=math.hypot(max(abs(x-32)-23,0),max(abs(y-32)-23,0))<=8
            color=(20,35,57,255) if rounded else (0,0,0,0)
            if rounded and any(distance(x,y,*s)<1.65 for s in segments): color=(154,213,255,255)
            if rounded and any(math.hypot(x-a,y-b)<3.1 for a,b in [(18,32),(57,32),(18,49),(57,49)]):color=(66,224,174,255)
            row.extend(color)
        pixels.append(row)
    def chunk(tag,data):
        return struct.pack(">I",len(data))+tag+data+struct.pack(">I",zlib.crc32(tag+data)&0xffffffff)
    return b"\x89PNG\r\n\x1a\n"+chunk(b"IHDR",struct.pack(">IIBBBBB",size,size,8,6,0,0,0))+chunk(b"IDAT",zlib.compress(b"".join(pixels),9))+chunk(b"IEND",b"")

def tar_gzip(path, cwd, names):
    # Both FPK and app.tgz must be gzip-compressed TAR archives.
    subprocess.run(["tar","--format=gnu","--owner=0","--group=0","--numeric-owner","-czf",str(path),"-C",str(cwd),*names],check=True)

def build(out):
    dist=ROOT/"ts"/"dist"
    if not (dist/"circuitjs.html").is_file():
        raise SystemExit("Run npm run build in ts first")
    out.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="circuitjsagent-") as tmp:
        tmp=pathlib.Path(tmp)
        pkg,app=tmp/"pkg",tmp/"app"
        pkg.mkdir();app.mkdir()
        shutil.copytree(dist,app/"www")
        # Manifest link is absolute upstream; use no PWA registration for fnOS alpha.
        html=app/"www"/"circuitjs.html"
        text=html.read_text(encoding="utf-8")
        import re
        text=re.sub(r'<link[^>]*rel=["\']manifest["\'][^>]*>',"",text)
        html.write_text(text,encoding="utf-8")
        for filename in ["agent-server.mjs","fnos-gateway.mjs"]:
            p=app/"server"/filename;p.parent.mkdir(exist_ok=True)
            shutil.copy2(ROOT/"ts"/"server"/filename,p)
        shutil.copy2(ROOT/"COPYING.txt",app/"COPYING.txt")
        write_text(app,"SOURCE.txt","Corresponding source: https://github.com/auto-void/circuitjs1/tree/agent-dev\n")
        privilege={"defaults":{"run-as":"package"},"username":NAME,"groupname":NAME}
        ui={".url":{NAME+".APPLICATION":{"title":"CircuitJS Agent","icon":"images/icon_{0}.png","type":"url","protocol":"","url":PREFIX+"/circuitjs.html","gatewaySocket":"app.sock","gatewayPrefix":PREFIX,"allUsers":False}}}
        for base in [pkg,app]:
            write_json(base,"config/privilege",privilege)
            write_json(base,"config/resource",{})
            write_json(base,"ui/config",ui)
            (base/"ui/images").mkdir(parents=True,exist_ok=True)
            for n in [64,256]:(base/"ui/images"/f"icon_{n}.png").write_bytes(icon(n))
        (pkg/"ICON.PNG").write_bytes(icon(64));(pkg/"ICON_256.PNG").write_bytes(icon(256))
        main=ROOT/"packaging"/"fnos"/"main"
        write_text(pkg,"cmd/main",main.read_text(),True)
        noop="#!/bin/bash\nexit 0\n"
        for action in ["install","config","upgrade","uninstall"]:
            write_text(pkg,f"cmd/{action}_init",noop,True)
        write_text(pkg,"cmd/install_callback",noop,True)
        write_text(pkg,"cmd/upgrade_callback",noop,True)
        write_text(pkg,"cmd/uninstall_callback",'#!/bin/bash\n"$(dirname "$0")/main" stop\n',True)
        write_text(pkg,"cmd/config_callback",'#!/bin/bash\nset -e\n"$(dirname "$0")/main" stop\n"$(dirname "$0")/main" start\n',True)
        fields=[
            {"type":"tips","helpText":"支持 OpenAI 兼容 API / CLIProxyAPI。API Key 仅由服务端使用；可先留空，安装后在应用设置中填写。"},
            {"type":"text","field":"wizard_llm_api_url","label":"API 地址","initValue":"","helpText":"例如 http://127.0.0.1:8317/v1"},
            {"type":"password","field":"wizard_llm_api_key","label":"API Key","helpText":"按 CPA 配置填写；不需要鉴权时可留空"},
            {"type":"text","field":"wizard_llm_model","label":"默认模型","initValue":"","helpText":"填写 CPA 的模型 ID 或别名"},
            {"type":"text","field":"wizard_llm_timeout_ms","label":"单轮超时（毫秒）","initValue":"1800000","helpText":"默认 30 分钟，允许 100–7200000 毫秒"}
        ]
        write_json(pkg,"wizard/install",[{"stepTitle":"安装 CircuitJS Agent","items":[{"type":"tips","helpText":"独立应用，依赖 Node.js 22，使用飞牛统一网关，不占用额外 TCP 端口。"}]},{"stepTitle":"AI 配置","items":fields}])
        write_json(pkg,"wizard/config",[{"stepTitle":"AI 配置","items":fields}])
        write_json(pkg,"wizard/upgrade",[{"stepTitle":"更新","items":[{"type":"tips","helpText":"更新会短暂停止服务，请先保存正在编辑的电路。"}]}])
        write_json(pkg,"wizard/uninstall",[{"stepTitle":"卸载","items":[{"type":"tips","helpText":"只卸载 CircuitJS Agent，不影响其他 CircuitJS 应用。"}]}])
        inner=pkg/"app.tgz"
        tar_gzip(inner,app,["."])
        checksum=hashlib.md5(inner.read_bytes()).hexdigest()
        manifest={
            "appname":NAME,"version":VERSION,"display_name":"CircuitJS Agent",
            "desc":"基于 CircuitJS 的多轮 AI 电路设计与仿真工具（Alpha）",
            "platform":"x86","source":"thirdparty","maintainer":"CircuitJS contributors",
            "maintainer_url":"https://github.com/auto-void/circuitjs1",
            "distributor":"CircuitJS Agent","distributor_url":"https://github.com/auto-void/circuitjs1",
            "desktop_uidir":"ui","checkport":"false","desktop_applaunchname":NAME+".APPLICATION",
            "os_min_version":"1.1.31","install_dep_apps":"nodejs_v22","checksum":checksum
        }
        write_text(pkg,"manifest","".join(f"{key:<22} = {value}\n" for key,value in manifest.items()))
        target=out/f"{NAME}_{VERSION}_x86.fpk"
        tar_gzip(target,pkg,["ICON.PNG","ICON_256.PNG","app.tgz","cmd","config","manifest","ui","wizard"])
        # Validate the actual compression format, not auto-detected tar extraction.
        subprocess.run(["gzip","-t",str(target)],check=True)
        subprocess.run(["tar","-tzf",str(target)],check=True,stdout=subprocess.DEVNULL)
        print(target)

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--out",type=pathlib.Path,default=ROOT/"release")
    build(parser.parse_args().out.resolve())
