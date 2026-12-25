#!/bin/zsh
set -eu
exec /usr/bin/python3 -IB - <<'PY'
import getpass, re, secrets, subprocess, sys

def main():
    if not sys.stdout.isatty():
        sys.exit("Open this file in Terminal on your Mac.")
    print("Screddy on SRC  ·  Private Telegram setup")
    print("Create an unused bot in @BotFather with /newbot. Keep your Hermes bot separate.")
    print("You can cancel with Control-C. The token goes directly to SRC over SSH.")
    print("Use a new bot. Wait until this helper opens Telegram before pressing Start.")
    print("After pairing, the bot can start and continue work in your Screddy IDE project.")
    print("Telegram will receive replies and status updates from that cloud project.")
    token = getpass.getpass("Paste the new bot token here (hidden) and press Return: ").strip()
    if not re.fullmatch(r"[0-9]{6,}:[0-9a-zA-Z_-]{20,}", token):
        sys.exit("This doesn't look like a Telegram bot token. Nothing was sent.")
    nonce = secrets.token_urlsafe(24)
    with subprocess.Popen(["/usr/bin/ssh","-T","-o","BatchMode=yes","-o","StrictHostKeyChecking=yes","-o","ClearAllForwardings=yes","-o","ForwardAgent=no","-o","ConnectTimeout=10","src","/bin/bash /opt/screddy-telegram/integrations/telegram-cloud/configure.sh"],stdin=subprocess.PIPE, stdout=subprocess.PIPE,text=True) as child:
        child.stdin.write(token+"\n"+nonce+"\n")
        child.stdin.close()
        del token
        ready=False
        for line in child.stdout:
            line=line.strip()
            bot=re.fullmatch(r"BOT ([a-zA-Z0-9_]{5,32})",line)
            if bot:
                print("Confirm this is your dedicated bot, @"+bot.group(1)+".")
                print("Telegram will open on this Mac. Tap Start in your personal account within three minutes.")
                print("If the bot name is wrong, close Telegram without tapping Start.")
                result=subprocess.run(["/usr/bin/open","tg://resolve?domain="+bot.group(1)+"&start="+nonce])
                if result.returncode: print("Telegram couldn't open. Install Telegram for Mac and try again.")
            elif line=="PAIRED":
                print("Account paired. Waiting for Telegram to accept the welcome message.")
            elif line=="READY":
                ready=True
            else:
                print(line)
        if child.wait()!=0 or not ready:
            sys.exit("Setup is incomplete. Keep your token private.")
        print("Telegram accepted the welcome. Send /threads in your new chat to verify replies.")

try:
    main()
except (KeyboardInterrupt,EOFError,BrokenPipeError):
    sys.exit("Setup cancelled. No token was printed.")
PY
