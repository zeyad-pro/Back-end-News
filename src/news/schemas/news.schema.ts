import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

@Schema({ timestamps: true })
export class News extends Document {
  @Prop({ required: true })
  title: string;

  @Prop({ required: true })
  summary: string;

  @Prop({ required: true, unique: true })
  link: string;

  @Prop({ required: true })
  sourceType: string; // 'youtube' أو 'tech_news'

  @Prop({ required: true })
  author: string;

  @Prop()
  imageUrl: string; // رابط الصورة الأساسي لكل خبر أو فيديو
}

export const NewsSchema = SchemaFactory.createForClass(News);