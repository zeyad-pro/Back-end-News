import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { News } from './schemas/news.schema';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { XMLParser } from 'fast-xml-parser';
import { YoutubeTranscript } from 'youtube-transcript';
import { Cron, CronExpression } from '@nestjs/schedule';

@Injectable()
export class NewsService implements OnModuleInit {
  private groqApiKey: string;

  constructor(
    @InjectModel(News.name) private newsModel: Model<News>,
    private configService: ConfigService,
  ) {
    this.groqApiKey = this.configService.get<string>('GROQ_API_KEY') || '';
  }

  async onModuleInit() {
    console.log('Starting News System...');
    // لتشغيل المهمة فوراً عند إقلاع السيرفر لأول مرة يمكنك إلغاء تعليق السطر التالي:
    // this.fetchAndSummarizeTechAndYoutube().catch(err => console.error(err.message));
  }

  // جدولة العمل يومياً الساعة 1 صباحاً بتوقيت السيرفر المحلي
  @Cron('0 1 * * *')
  async handleDailySync() {
    console.log('⏰ [Cron Job] Starting daily automated synchronization at 1:00 AM...');
    await this.fetchAndSummarizeTechAndYoutube();
  }

  private extractYoutubeId(url: string): string | null {
    const regExp = /^.*(?:(?:youtu\.be\/|v\/|vi\/|u\/\w\/|embed\/|shorts\/)|(?:(?:watch)?\?v(?:i)?=|\&v(?:i)?=))([^#\&\?]*).*/;
    const match = url.match(regExp);
    return (match && match[1].length === 11) ? match[1] : null;
  }

  private async fetchYoutubeTranscript(videoId: string): Promise<string> {
    try {
      const transcriptArr = await YoutubeTranscript.fetchTranscript(videoId, { lang: 'ar' });
      console.log("get video id:", videoId);
      return transcriptArr.map(t => t.text).join(' ').substring(0, 4000);
    } catch {
      try {
        const transcriptArr = await YoutubeTranscript.fetchTranscript(videoId);
        console.log("get video text by id:", videoId);
        return transcriptArr.map(t => t.text).join(' ').substring(0, 4000);
      } catch {
        return '';
      }
    }
  }

  private extractFullText(html: string): string {
    if (!html) return '';
    let cleanHtml = html
      .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<style[^>]*>[\s\S]*?<\/script>/gi, '') 
      .replace(/\n/g, '');

    const mainMatch = cleanHtml.match(/<article[^>]*>([\s\S]*?)<\/article>/i) ||
                      cleanHtml.match(/<div[^>]+class=["'][^"']*(?:entry-content|post-content|article-content|single-post|main-content)[^"']*["'][^>]*>([\s\S]*?)<\/div>/i) ||
                      cleanHtml.match(/<main[^>]*>([\s\S]*?)<\/main>/i);

    if (mainMatch) cleanHtml = mainMatch[1];

    const paragraphRegex = /<p[^>]*>([\s\S]*?)<\/p>/gi;
    const paragraphs: string[] = [];
    let match;
    while ((match = paragraphRegex.exec(cleanHtml)) !== null) {
      const text = match[1].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      if (text.length > 20) paragraphs.push(text);
    }

    return paragraphs.length > 0 
      ? paragraphs.join('\n\n').substring(0, 8000)
      : cleanHtml.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().substring(0, 8000);
  }

  private extractMainImage(html: string): string {
    if (!html) return '';
    const ogMatch = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
    if (ogMatch && ogMatch[1]) return ogMatch[1];

    const twitterMatch = html.match(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i);
    if (twitterMatch && twitterMatch[1]) return twitterMatch[1];

    return '';
  }

  private async getHighQualityYoutubeThumbnail(videoId: string): Promise<string> {
    const maxResUrl = `https://img.youtube.com/vi/${videoId}/maxresdefault.jpg`;
    try {
      await axios.head(maxResUrl, { timeout: 2000 });
      console.log("get video thumbnail:", videoId);
      return maxResUrl;
    } catch {
      return `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`;
    }
  }

  private async callGroqWithRetry(prompt: string, apiKey: string, model: string = 'llama-3.1-8b-instant', retries: number = 3, delayMs: number = 5000): Promise<any> {
    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        const response = await axios.post(
          'https://api.groq.com/openai/v1/chat/completions',
          { model, messages: [{ role: 'user', content: prompt }], response_format: { type: 'json_object' }, temperature: 0.2 },
          { headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, timeout: 60000 }
        );
        return response.data;
      } catch (error) {
        const isNetwork = error.code === 'EAI_AGAIN' || error.code === 'ENOTFOUND' || error.code === 'ECONNRESET' || error.code === 'ETIMEDOUT';
        const isRate = error.response && (error.response.status === 429 || error.response.status === 503);
        
        if (isNetwork && attempt < retries) {
          await new Promise(res => setTimeout(res, 10000));
        } else if (isRate && attempt < retries) {
          const retryAfter = error.response.headers['retry-after'];
          await new Promise(res => setTimeout(res, retryAfter ? parseInt(retryAfter, 10) * 1000 : delayMs * attempt));
        } else {
          if (attempt === retries) throw error;
          await new Promise(res => setTimeout(res, delayMs));
        }
      }
    }
  }

  async fetchAndSummarizeTechAndYoutube() {
    try {
      const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", trimValues: true });
      const FEEDS = [
        'https://www.youtube.com/feeds/videos.xml?channel_id=UCcZAb104e_K7yJc8e_hPyDQ', 
        'https://www.youtube.com/feeds/videos.xml?channel_id=UCIvkyOth3_zSxE32OqQqjtg', 
        'https://www.youtube.com/feeds/videos.xml?channel_id=UC5_gU3yj0NfKwAEvYynacpw', 
        'https://www.youtube.com/feeds/videos.xml?channel_id=UCscz2NaWRYuaDrwKBJkkVLQ', 
        'https://www.youtube.com/feeds/videos.xml?channel_id=UCXwoUnmdVV8oMCp4wNfva8Q', 
        'https://blog.google/rss', 'https://openai.com/news/rss.xml', 'https://machinelearning.apple.com/rss.xml', 
        'https://www.youtube.com/feeds/videos.xml?channel_id=UC5Mc3S6FstQIInb8_C_wSlA', 
        'https://www.youtube.com/feeds/videos.xml?channel_id=UC_x5XG1OV2P6uZZ5FSM9Ttw'  
      ];

      console.log(`\n[1/4] 🌐 Fetching RSS/YouTube Feeds... Total sources: ${FEEDS.length}`);
      let allItems: any[] = [];
      for (let idx = 0; idx < FEEDS.length; idx++) {
        const url = FEEDS[idx];
        try {
          const response = await axios.get(url, { timeout: 10000 });
          const jsonObj = parser.parse(response.data);
          const isYoutube = url.includes('youtube.com');
          
          if (isYoutube) {
            const entries = jsonObj.feed?.entry;
            if (entries) {
              const arr = Array.isArray(entries) ? entries : [entries];
              for (const entry of arr) {
                const link = entry.link?.['@_href'] || entry.link?.[0]?.['@_href'] || '';
                const videoId = this.extractYoutubeId(link);
                allItems.push({
                  title: entry.title,
                  rawDescription: entry['media:group']?.['media:description'] || entry.summary || '',
                  sourceType: 'youtube',
                  author: jsonObj.feed?.author?.name || 'Creator',
                  link,
                  imageUrl: videoId ? await this.getHighQualityYoutubeThumbnail(videoId) : '',
                  videoId
                });
              }
            }
          } else {
            const items = jsonObj.rss?.channel?.item;
            if (items) {
              const arr = Array.isArray(items) ? items : [items];
              arr.forEach(item => {
                allItems.push({
                  title: item.title,
                  rawDescription: item.description || item['content:encoded'] || '',
                  sourceType: 'tech_news',
                  author: jsonObj.rss?.channel?.title || 'Tech',
                  link: item.link || '',
                  imageUrl: item['enclosure']?.['@_url'] || item['media:content']?.['@_url'] || ''
                });
              });
            }
          }
          console.log(`   🔹 Fetched feed (${idx + 1}/${FEEDS.length}): ${url.substring(0, 50)}...`);
        } catch (err) {
          console.error(`   ❌ Feed Error [${url}]:`, err.message);
        }
      }

      console.log(`\n[2/4] 🔍 Filtering duplicate items against DB... Total fetched: ${allItems.length}`);
      const allLinks = allItems.map(item => item.link);
      const existingNews = await this.newsModel.find({ link: { $in: allLinks } }, { link: 1 }).exec();
      const existingLinksSet = new Set(existingNews.map(doc => doc.link));

      // تصفية كل العناصر غير الموجودة في الداتابيز أولاً
      const freshItems = allItems.filter(item => !existingLinksSet.has(item.link));

      // تفكيك العناصر إلى مصفوفتين لضبط النسبة (50% يوتيوب : 50% مقالات)
      const youtubeItems = freshItems.filter(item => item.sourceType === 'youtube');
      const techItems = freshItems.filter(item => item.sourceType === 'tech_news');

      // تطبيق تحديد الحد الأقصى: 50 عنصر يوتيوب (طويل وشورتس) و 50 مقالاً من الأحدث للأقدم
      const selectedYoutube = youtubeItems.slice(-50);
      const selectedTech = techItems.slice(-50);

      // دمج العناصر المختارة معاً
      let newsToProcess = [...selectedYoutube, ...selectedTech];

      console.log(`   📊 Filter Summary -> Total Youtube Selected: ${selectedYoutube.length}/50 | Total Articles Selected: ${selectedTech.length}/50`);
      console.log(`   ✨ Total balance-trimmed items to process: ${newsToProcess.length}`);
      
      if (newsToProcess.length === 0) {
        console.log('✅ No new unique balance items found. System up to date.');
        return;
      }

      console.log(`\n[3/4] 📄 Extracting content & video transcripts...`);
      const payload: any[] = [];
      for (let i = 0; i < newsToProcess.length; i++) {
        const item = newsToProcess[i];
        let textToAnalyze = '';

        console.log(`   ⏳ [${i + 1}/${newsToProcess.length}] Processing: "${item.title.substring(0, 40)}..."`);

        if (item.sourceType === 'youtube' && item.videoId) {
          textToAnalyze = await this.fetchYoutubeTranscript(item.videoId) || item.rawDescription.substring(0, 4000);
        } else {
          try {
            const htmlResponse = await axios.get(item.link, { headers: { 'User-Agent': 'Mozilla/5.0' }, timeout: 15000 });
            textToAnalyze = this.extractFullText(htmlResponse.data) || item.rawDescription.replace(/<[^>]*>/g, '').substring(0, 4000);
            const coverImage = this.extractMainImage(htmlResponse.data);
            if (coverImage) item.imageUrl = coverImage;
          } catch {
            textToAnalyze = item.rawDescription.replace(/<[^>]*>/g, '').substring(0, 4000);
          }
        }
        payload.push({ id: i, title: item.title, content: textToAnalyze || 'No content' });
      }

      // --- مرحلة الـ AI مع معالجة عنصر بعنصر والتخزين الفوري المطور ---
      console.log(`\n[4/4] 🧠 Starting AI Summarization (Groq)... Processing items individually.`);

      for (let i = 0; i < payload.length; i++) {
        const item = payload[i];
        const cleanContent = item.content.substring(0, 2500); 
        const singleItemChunk = [{ id: item.id, title: item.title, content: cleanContent }];

        console.log(`   🚀 [${i + 1}/${payload.length}] Sending item to Groq API...`);

        try {
          const prompt = `أنت صحفي تقني خبير. اكتب ملخص معلوماتي عميق ومكثف يغني تماماً عن التفاصيل. استخرج الوقائع، الأرقام والمواصفات. اكتب بلغة فصحى وسلسة على شكل فقرة سردية متماسكة بدون نقاط (no bullet points). الرد ككائن JSON فقط بجذر "summaries" يحتوي مصفوفة كائنات بها "id" و "summary". البيانات: ${JSON.stringify(singleItemChunk)}`;
          
          const res = await this.callGroqWithRetry(prompt, this.groqApiKey);
          let raw = res.choices[0].message.content;
          if (typeof raw === 'string') raw = raw.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
          const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;

          if (parsed && parsed.summaries && parsed.summaries.length > 0) {
            const sItem = parsed.summaries[0];
            const orig = newsToProcess[sItem.id];

            if (orig && sItem.summary) {
              const docToSave = {
                title: orig.title,
                summary: sItem.summary,
                link: orig.link,
                sourceType: orig.sourceType,
                author: orig.author,
                imageUrl: orig.imageUrl || 'https://placehold.co/600x400?text=Tech+News'
              };

              await this.newsModel.create(docToSave);
              console.log(`   ✅ Item [${i + 1}/${payload.length}] summarized and saved to DB.`);
            }
          }

          await new Promise(res => setTimeout(res, 2000));

        } catch (err) {
          console.error(`   ❌ Error processing item [${i + 1}/${payload.length}]:`, err.message);
          if (err.response?.status === 429) {
            console.log(`   ⚠️ Rate limit hit. Cooling down for 15 seconds...`);
            await new Promise(res => setTimeout(res, 15000));
          }
        }
      }

      console.log(`\n⚡ Processing complete for today's balanced queue! 🎉\n`);
    } catch (error) {
      console.error('💥 Fatal System Error:', error.message);
    }
  }

  async getTodayFeed() {
    const oneWeekAgo = new Date();
    oneWeekAgo.setDate(oneWeekAgo.getDate() - 7);
    return this.newsModel.find({ createdAt: { $gte: oneWeekAgo } }).sort({ createdAt: -1 }).exec();
  }
}