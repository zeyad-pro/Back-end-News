import { Controller, Get } from '@nestjs/common';
import { NewsService } from './news.service';

@Controller('feed') // الرابط هيكون: http://localhost:3000/feed
export class NewsController {
  constructor(private readonly newsService: NewsService) {}


  @Get('')
  async getFeed() {
    return await this.newsService.getTodayFeed();
  }
  @Get('fetch-now')
  async forceFetch() {
    await this.newsService.fetchAndSummarizeTechAndYoutube();
    return { message: 'تم سحب وتلخيص الأخبار بنجاح!' };
  }
}