// 大家的梗：玩家偷偷投稿的題目，以及每一題誰懂、誰沒聽過。
// 題庫因此由全體玩家慢慢篩出來，不必由哪一個人先看過整份清單。
// 內容只存在遊戲主機的 logs/word-pool.json，網頁上只有投稿者自己看得到自己投了什麼。
import fs from 'node:fs';
import crypto from 'node:crypto';

const MAX_PER_PERSON = 80;
const MAX_TOTAL = 1500;
const RETIRE_VOTES = 2; // 至少這麼多人沒聽過，而且比懂的人多，就不再出這一題
const SAVE_DELAY_MS = 500;

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

export class WordPool {
  constructor(file) {
    this.file = file;
    this.words = []; // [{ word, alias, about, by }]
    this.votes = new Map(); // word -> { know: [投票者], no: [投票者] }，每個人只留最後一次
    this._timer = null;
    this.load();
  }

  load() {
    let text;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch {
      return; // 還沒有人投稿
    }
    try {
      const data = JSON.parse(text);
      this.words = (data.words || []).filter(w => w?.word);
      this.votes = new Map(Object.entries(data.votes || {}));
    } catch (err) {
      // 檔案壞了就先改名留著，不要讓下一次存檔把大家的投稿蓋掉
      const kept = `${this.file}.bad-${Date.now()}`;
      try { fs.renameSync(this.file, kept); } catch { /* 改不了名也照常開房 */ }
      console.error(`[大家的梗] 讀取失敗，原檔改名為 ${kept}：`, err.message);
    }
  }

  toText() {
    return JSON.stringify({ words: this.words, votes: Object.fromEntries(this.votes) }, null, 1);
  }

  // 有人猜中時也會記一票，所以放到背景寫，慢硬碟才不會卡住正在進行的作畫
  save() {
    this._timer ??= setTimeout(() => {
      this._timer = null;
      const tmp = `${this.file}.tmp`;
      fs.promises.writeFile(tmp, this.toText())
        .then(() => fs.promises.rename(tmp, this.file))
        .catch(err => console.error('[大家的梗] 存檔失敗', err.message));
    }, SAVE_DELAY_MS);
  }

  flush() {
    if (!this._timer) return;
    clearTimeout(this._timer);
    this._timer = null;
    try {
      fs.writeFileSync(this.file, this.toText());
    } catch (err) {
      console.error('[大家的梗] 存檔失敗', err.message);
    }
  }

  // 投稿者與投票者只存雜湊：瀏覽器識別碼可以用來接回座位，不能原樣寫進檔案
  static voter(clientId) {
    return crypto.createHash('sha256').update(String(clientId)).digest('hex').slice(0, 16);
  }

  // 回傳無法投稿的原因；可以投就回傳空字串
  whyFull(by) {
    if (this.words.filter(w => w.by === by).length >= MAX_PER_PERSON) return `每個人最多投 ${MAX_PER_PERSON} 題，可以先刪掉幾題再投`;
    return this.words.length >= MAX_TOTAL ? '投稿已經滿了' : '';
  }

  add(by, { word, alias, about }) {
    this.words.push({ word, alias, about, by });
    this.vote(word, by, true);
  }

  // 只能刪自己投的
  remove(by, word) {
    const i = this.words.findIndex(w => w.word === word && w.by === by);
    if (i < 0) return false;
    this.words.splice(i, 1);
    this.votes.delete(word);
    this.save();
    return true;
  }

  mine(by) {
    return this.words.filter(w => w.by === by).map(({ word, alias, about }) => ({ word, alias, about }));
  }

  // knows：true 懂、false 沒聽過、null 收回
  vote(word, by, knows) {
    const old = this.votes.get(word) || { know: [], no: [] };
    const without = list => list.filter(v => v !== by);
    const next = {
      know: knows === true ? [...without(old.know), by] : without(old.know),
      no: knows === false ? [...without(old.no), by] : without(old.no),
    };
    if (same(next.know, old.know) && same(next.no, old.no)) return;
    if (next.know.length || next.no.length) this.votes.set(word, next);
    else this.votes.delete(word);
    this.save();
  }

  isRetired(word) {
    const v = this.votes.get(word);
    return Boolean(v) && v.no.length >= RETIRE_VOTES && v.no.length > v.know.length;
  }

  // 已經有人沒聽過、還沒有人證明看得懂：先少出一點
  isDoubtful(word) {
    const v = this.votes.get(word);
    return Boolean(v) && v.no.length > v.know.length;
  }
}
