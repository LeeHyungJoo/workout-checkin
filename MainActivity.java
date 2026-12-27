package kr.oww.workout;
import android.app.*;
import android.os.Bundle;
import android.content.Intent;
import android.net.Uri;
import android.webkit.*;
import android.widget.*;
import android.view.*;
import java.io.*;
public class MainActivity extends Activity {
 WebView web;
 ValueCallback<Uri[]> pending;
 static final String HOME="https://offline.invalid/";
 String group;
 Button tab(LinearLayout bar,String name){
  Button b=new Button(this);b.setText(name);bar.addView(b,new LinearLayout.LayoutParams(0,-2,1));return b;
 }
 public void onCreate(Bundle state){
  super.onCreate(state);
  group=getPreferences(0).getString("group","");
  LinearLayout root=new LinearLayout(this);root.setOrientation(1);
  root.setOnApplyWindowInsetsListener((v,i)->{v.setPadding(i.getSystemWindowInsetLeft(),i.getSystemWindowInsetTop(),i.getSystemWindowInsetRight(),i.getSystemWindowInsetBottom());return i.consumeSystemWindowInsets();});
  LinearLayout bar=new LinearLayout(this);root.addView(bar);
  web=new WebView(this);root.addView(web,new LinearLayout.LayoutParams(-1,0,1));
  tab(bar,"내 운동").setOnClickListener(v->web.loadUrl(HOME));
  tab(bar,"그룹 피드").setOnClickListener(v->{if(group.isEmpty())setup();else web.loadUrl(group);});
  tab(bar,"서버 설정").setOnClickListener(v->setup());
  WebSettings s=web.getSettings();s.setJavaScriptEnabled(true);s.setDomStorageEnabled(true);s.setAllowFileAccess(false);s.setAllowContentAccess(false);
  web.setWebViewClient(new WebViewClient(){
   public boolean shouldOverrideUrlLoading(WebView w,WebResourceRequest r){return true;}
   public WebResourceResponse shouldInterceptRequest(WebView w,WebResourceRequest r){
    if(HOME.equals(r.getUrl().toString()))try{return new WebResourceResponse("text/html","UTF-8",getAssets().open("index.html"));}catch(IOException e){throw new IllegalStateException(e);}
    return null;
   }
  });
  web.setWebChromeClient(new WebChromeClient(){
   public boolean onShowFileChooser(WebView w,ValueCallback<Uri[]> cb,FileChooserParams params){
    if(pending!=null)pending.onReceiveValue(null);
    pending=cb;
    startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("image/*"),10);
    return true;
   }
  });
  setContentView(root);web.loadUrl(HOME);
 }
 protected void onActivityResult(int code,int result,Intent data){
  super.onActivityResult(code,result,data);
  if(code==10&&pending!=null){
   Uri u=result==RESULT_OK&&data!=null?data.getData():null;
   pending.onReceiveValue(u!=null&&"content".equals(u.getScheme())?new Uri[]{u}:null);pending=null;
  }
 }
 void setup(){
  EditText input=new EditText(this);input.setSingleLine();input.setText(group);input.setHint("https://");
  new AlertDialog.Builder(this).setTitle("그룹 피드 연결").setMessage("친구들과 함께 사용할 오운완 서버의 HTTPS 주소를 입력하세요. 신뢰하는 서버만 연결하세요. 내 운동 기록은 자동 공유되지 않아요.").setView(input).setNegativeButton("취소",null).setPositiveButton("연결",(d,x)->{
   String url=input.getText().toString().trim();
   if(!url.matches("https://[a-zA-Z0-9.-]+(:[0-9]+)?/?")||url.contains("offline.invalid")){Toast.makeText(this,"HTTPS 주소를 확인해 주세요.",Toast.LENGTH_LONG).show();return;}
   group=url.endsWith("/")?url:url+"/";getPreferences(0).edit().putString("group",group).apply();web.loadUrl(group);
  }).show();
 }
}
